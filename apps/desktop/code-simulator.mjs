/* oxlint-disable anti-slop/no-runtime-typeof -- Desktop IPC receives untyped values. Validate them before native operations. */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createApprovals } from "./code-simulator-approval.mjs";
import {
  clearVideo,
  command,
  disposeDevice,
  openDevice,
} from "./code-simulator-device.mjs";
import {
  describeElements,
  devices,
  exec,
  findByLabel,
  pickDevice,
  projectApp,
  simctl,
  TOOLS,
  UDID,
} from "./code-simulator-tools.mjs";

const GRANT_MS = 8000;

// The agent holds the device until its turn ends. This only catches a turn
// whose end never arrives.
const AGENT_IDLE_MS = 30 * 60_000;

// MCP clients stop a long call, so a longer one answers "running".
const CALL_WAIT_MS = 40_000;

// The first read after a boot is slow. The helper gives up before this.
const INSPECT_TIMEOUT_MS = 25_000;

const MAX_INSPECT_CHARS = 300 * 1024;

const MAX_SCREENSHOT_BYTES = 2 * 1024 * 1024;

const editingKeys = new Set([
  "Backspace",
  "Delete",
  "Enter",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
]);

export function validSimulatorInput(value) {
  if (!value || typeof value !== "object") {
    return false;
  }

  const { action, landscape, payload } = value;

  if (
    landscape !== undefined &&
    !(landscape === true && (action === "tap" || action === "swipe"))
  ) {
    return false;
  }

  if (action === "tap" || action === "swipe") {
    return (
      Array.isArray(payload) &&
      payload.length === (action === "tap" ? 2 : 4) &&
      payload.every((item) => Number.isFinite(item) && item >= 0 && item <= 1)
    );
  }

  if (action === "text") {
    return (
      typeof payload === "string" &&
      payload.length > 0 &&
      Buffer.byteLength(payload) <= 256
    );
  }

  if (action === "key") {
    return editingKeys.has(payload);
  }

  return (action === "home" || action === "rotate") && payload == null;
}

export function installCodeSimulator(
  window,
  origin,
  { ask, child, helper, companion }
) {
  const contents = window.webContents;
  // The panel's lease on one chat: its grant must be renewed.
  let active;
  // The chat whose agent holds the device, until its turn ends.
  let agent;
  // The one connected simulator. It stays while the panel or the agent holds it.
  let device;
  let selection;
  let pending;
  let cleanup = Promise.resolve();
  // Chats where the person took control. It stays until they hand it back.
  const manual = new Set();

  const approvals = createApprovals(ask, (id) => {
    // An open panel then shows how to allow it.
    if (active?.id === id) {
      contents.send("nakama:code-simulator-open", id);
    }
  });

  function stopDevice() {
    if (!device) {
      return;
    }

    const current = device;
    device = undefined;
    current.abort.abort();
    current.video = null;
    current.reply?.({ ok: false });
    cleanup = cleanup.then(() => disposeDevice(current));
  }

  /** Stops the device once neither the panel nor the agent holds it. */
  function releaseDevice() {
    if (
      device &&
      device.sessionId !== active?.id &&
      device.sessionId !== agent?.id
    ) {
      stopDevice();
    }
  }

  function dropPanel() {
    if (!active) {
      return;
    }

    clearTimeout(active.expiry);
    active.abort.abort();

    // Nobody plays the video now, so keep none of it.
    if (device?.video && device.sessionId === active.id) {
      clearVideo(device.video);
    }

    active = undefined;
    releaseDevice();
  }

  function close(forget = false) {
    pending = undefined;
    dropPanel();

    if (forget) {
      selection = undefined;
    }
  }

  function dropAgent() {
    if (!agent) {
      return;
    }

    clearTimeout(agent.expiry);
    agent.abort.abort();
    agent = undefined;
    releaseDevice();
  }

  function onGrant(message) {
    if (
      !pending ||
      pending.expires < Date.now() ||
      message?.type !== "nakama:simulator-grant" ||
      message.challenge !== pending.challenge ||
      message.sessionId !== pending.id ||
      typeof message.userId !== "string" ||
      typeof message.orgId !== "string"
    ) {
      return;
    }

    const owner = [message.orgId, message.userId, pending.id].join("/");
    const { id } = pending;

    if (active?.owner !== owner) {
      dropPanel();
      active = { abort: new AbortController(), id, owner };
    }

    pending = undefined;
    const current = active;
    clearTimeout(current.expiry);
    current.expires = Date.now() + GRANT_MS;
    current.expiry = setTimeout(() => {
      if (active === current) {
        close();
      }
    }, GRANT_MS);
  }

  const onMessage = (message) => {
    if (message?.type === "code-simulator-command") {
      void onAgentCommand(message);
    } else if (
      message?.type === "code-simulator-turn-ended" &&
      agent?.id === message.sessionId
    ) {
      dropAgent();
    } else {
      onGrant(message);
    }
  };

  child.on("message", onMessage);
  const invalidate = () => close(true);

  const stopAll = () => {
    dropAgent();
    close(true);
  };

  contents.on("did-start-navigation", (details) => {
    if (details.isMainFrame) {
      invalidate();
    }
  });
  contents.on("render-process-gone", invalidate);
  child.once("disconnect", stopAll);
  window.on("minimize", () => close());
  window.on("hide", () => close());
  window.once("closed", () => {
    stopAll();
    child.off("message", onMessage);
    child.off("disconnect", stopAll);
  });

  /** Boots and connects one simulator for a chat. False when it cannot. */
  async function connect(sessionId, id) {
    const current = {
      abort: new AbortController(),
      id,
      lost: () => {
        if (device === current) {
          stopDevice();
        }
      },
      sessionId,
    };

    device = current;

    try {
      await cleanup;

      if (
        await openDevice(current, {
          companion,
          helper,
          watched: () => active?.id === sessionId,
        })
      ) {
        current.ready = true;

        return true;
      }
    } catch (error) {
      if (!current.abort.signal.aborted) {
        console.error("Cannot connect to the simulator", error.message);
      }
    }

    if (device === current) {
      stopDevice();
    }

    return false;
  }

  /** Points on the screen as it is turned now: the long side is x in landscape. */
  function screenOf(current) {
    const { width, height } = current.dimensions;

    return current.landscape
      ? { height: width, width: height }
      : { height, width };
  }

  async function inspect(current) {
    const reply = await command(current, ["inspect", null], {
      limit: MAX_INSPECT_CHARS,
      timeout: INSPECT_TIMEOUT_MS,
    });

    if (!reply.ok) {
      throw new Error("Could not read the screen. Try again.");
    }

    const elements = reply.elements.filter((item) => item?.frame);
    const app = elements.find((item) => item.type === "Application");

    if (app) {
      current.landscape = app.frame.width > app.frame.height;
    }

    return elements;
  }

  /** A JPEG of the screen, one pixel per point, so its pixels are tap points. */
  async function screenshot(current) {
    const { signal } = current.abort;
    const file = join(current.directory, "screen.jpg");

    await simctl(["io", current.id, "screenshot", "--type=jpeg", file], {
      signal,
    });

    const { stdout } = await exec(
      TOOLS.sips,
      ["-g", "pixelWidth", "-g", "pixelHeight", file],
      { signal }
    );

    const [width, height] = [...stdout.matchAll(/pixel\w+: (\d+)/g)].map(
      (match) => Number(match[1])
    );

    current.landscape = width > height;
    const screen = screenOf(current);

    await exec(
      TOOLS.sips,
      ["-z", String(screen.height), String(screen.width), file],
      { signal }
    );

    const bytes = await readFile(file);

    if (bytes.length > MAX_SCREENSHOT_BYTES) {
      throw new Error("The screenshot is too large.");
    }

    return {
      image: bytes.toString("base64"),
      result: `Screenshot of ${current.info.name}, ${screen.width}x${screen.height}. Its pixels are the x and y for tap and swipe.`,
    };
  }

  function takeHold(id) {
    if ((agent && agent.id !== id) || (device && device.sessionId !== id)) {
      throw new Error("The simulator is in use by another chat.");
    }

    agent ??= { abort: new AbortController(), id };
    const current = agent;
    clearTimeout(current.expiry);
    current.expiry = setTimeout(() => {
      if (agent === current) {
        dropAgent();
      }
    }, AGENT_IDLE_MS);

    return current;
  }

  function agentDevice(id) {
    if (device?.sessionId !== id || !device.ready) {
      throw new Error("No simulator is open in this chat. Use launch first.");
    }

    takeHold(id);

    return device;
  }

  async function launch(hold, { app, device: wanted, root }) {
    const { signal } = hold.abort;
    const path = app ? await projectApp(root, app) : null;
    const target = await pickDevice(wanted, device?.id, signal);

    signal.throwIfAborted();
    contents.send("nakama:code-simulator-open", hold.id);

    if (device?.id !== target.id || !device.ready) {
      stopDevice();

      if (!(await connect(hold.id, target.id))) {
        throw new Error(`Could not connect to ${target.name}.`);
      }

      contents.send("nakama:code-simulator-open", hold.id);
    }

    signal.throwIfAborted();
    const current = device;

    if (path) {
      const { stdout } = await exec("/usr/bin/plutil", [
        "-extract",
        "CFBundleIdentifier",
        "raw",
        join(path, "Info.plist"),
      ]);

      await simctl(["install", current.id, path], { signal, timeout: 120_000 });
      await simctl(
        ["launch", "--terminate-running-process", current.id, stdout.trim()],
        { signal, timeout: 60_000 }
      );
      // Let the first screen draw before the picture.
      await new Promise((done) => setTimeout(done, 1500));
    }

    signal.throwIfAborted();
    const shot = await screenshot(current);

    return {
      ...shot,
      result: `${path ? "Launched the app" : "Connected"} on ${target.name} (${target.runtime}). ${shot.result}`,
    };
  }

  /** The work's value, or a note to call again when it takes too long. */
  async function orCallAgain(id, action, work) {
    let timer;

    const waiting = new Promise((done) => {
      timer = setTimeout(
        () =>
          done({
            result: `${
              approvals.pending(id)
                ? "waiting: the person has not answered the permission dialog"
                : "running: the simulator still starts"
            }. Call ${action} again with the same input to wait.`,
          }),
        CALL_WAIT_MS
      );
    });

    try {
      return await Promise.race([work, waiting]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** A coding agent needs the person's permission, once per chat. */
  async function approve(id, { codingAgent, root }) {
    if (codingAgent) {
      await approvals.wait(id, codingAgent, root);
    }
  }

  /** One launch at a time. The same call again waits for the one that runs. */
  async function launchOrWait(id, fields) {
    const hold = takeHold(id);
    const key = JSON.stringify([fields.app, fields.device]);

    if (hold.launch && hold.launch.key !== key) {
      throw new Error("Another launch still runs. Repeat that launch to wait.");
    }

    if (!hold.launch) {
      const work = approve(id, fields).then(() => {
        hold.abort.signal.throwIfAborted();

        return launch(hold, fields);
      });

      // Its error goes to the call that waits for it, which can come later.
      work.catch(() => undefined);
      hold.launch = { key, work };
    }

    const { work } = hold.launch;

    return orCallAgain(
      id,
      "launch",
      work.finally(() => {
        if (hold.launch?.work === work) {
          hold.launch = undefined;
        }
      })
    );
  }

  /** Permission for a build, and the iPhone it is for. The server builds. */
  function prepareBuild(id, fields) {
    return orCallAgain(
      id,
      "build",
      approve(id, fields).then(async () => {
        const target = await pickDevice(
          fields.device,
          device?.id,
          AbortSignal.timeout(10_000)
        );

        return { device: target.id, result: target.name };
      })
    );
  }

  async function agentInput(id, { action, fields }) {
    const current = agentDevice(id);

    if (manual.has(id)) {
      throw new Error(
        "The person has control of the simulator. Wait until they hand it back."
      );
    }

    let payload = null;

    if (action === "tap" || action === "swipe") {
      const point =
        action === "tap" && fields.label !== undefined
          ? findByLabel(await inspect(current), fields.label, screenOf(current))
          : [fields.x, fields.y];

      const points =
        action === "swipe" ? [...point, fields.toX, fields.toY] : point;

      const { width, height } = screenOf(current);
      payload = points.map((value, index) =>
        value === undefined ? value : value / (index % 2 ? height : width)
      );
    } else if (action === "type") {
      payload = fields.text;
    } else if (action === "key") {
      payload = fields.key;
    }

    const input = {
      action: action === "type" ? "text" : action,
      ...(payload !== null && { payload }),
      ...(current.landscape && payload?.map && { landscape: true }),
    };

    if (!validSimulatorInput(input)) {
      throw new Error(
        "Use a label, or x and y inside the last screenshot. Text can have 256 bytes."
      );
    }

    // The person can take control while a label is looked up.
    if (manual.has(id) || !(await sendInput(current, input))) {
      throw new Error("The simulator did not accept the input.");
    }

    return { result: "Done" };
  }

  async function sendInput(current, { action, landscape, payload }) {
    const reply = await command(
      current,
      landscape ? [action, payload, true] : [action, payload ?? null]
    );

    return reply.ok === true;
  }

  async function runAgentAction(message) {
    const { action, fields, sessionId } = message;

    switch (action) {
      case "devices": {
        const list = await devices(AbortSignal.timeout(10_000));

        return {
          result:
            list
              .map(
                ({ name, runtime, state }) => `${name} (${runtime}) ${state}`
              )
              .join("\n") || "No iPhone simulator is available.",
        };
      }

      case "build":
        return prepareBuild(sessionId, fields);
      case "launch":
        return launchOrWait(sessionId, fields);
      case "screenshot":
        return screenshot(agentDevice(sessionId));
      case "inspect": {
        const current = agentDevice(sessionId);
        const elements = await inspect(current);

        return { result: describeElements(elements, screenOf(current)) };
      }

      case "tap":
      case "swipe":
      case "type":
      case "key":
      case "home":
      case "rotate":
        return agentInput(sessionId, message);
      default:
        throw new Error("Unknown simulator action.");
    }
  }

  async function onAgentCommand(message) {
    const reply = { id: message.id, type: "code-simulator-result" };

    try {
      Object.assign(reply, await runAgentAction(message));
    } catch (error) {
      reply.error = error.message;
    }

    if (child.connected) {
      child.send(reply, (error) => {
        if (error && child.connected) {
          console.error(error);
        }
      });
    }
  }

  /** Who controls the device in this chat; null when only the person can. */
  function controlOf(id) {
    if (manual.has(id)) {
      return "user";
    }

    return agent?.id === id ? "agent" : null;
  }

  contents.ipc.handle(
    "nakama:code-simulator",
    async (event, action, id, value) => {
      if (
        event.senderFrame !== contents.mainFrame ||
        !event.senderFrame?.url.startsWith(origin + "/") ||
        typeof id !== "string" ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(id) ||
        !child.connected
      ) {
        return null;
      }

      // A chat page asks this as it opens, before it has a grant.
      if (action === "agent") {
        return agent?.id === id && device?.sessionId === id;
      }

      if (action === "challenge") {
        if (active && active.id !== id) {
          close();
        }

        if (window.isMinimized() || !window.isVisible()) {
          return null;
        }

        pending = {
          challenge: randomUUID(),
          expires: Date.now() + GRANT_MS,
          id,
        };

        return pending.challenge;
      }

      if (action === "hide" || action === "disconnect") {
        if (active?.id === id || pending?.id === id) {
          if (action === "disconnect" && device?.sessionId === id) {
            stopDevice();
          }

          close(action === "disconnect");

          return true;
        }

        return null;
      }

      const current = active;

      if (current?.id !== id || current.expires <= Date.now()) {
        return null;
      }

      if (action === "ready") {
        return true;
      }

      if (action === "take" || action === "hand-back") {
        manual[action === "take" ? "add" : "delete"](id);

        return true;
      }

      if (action === "allow") {
        return approvals.allow(id);
      }

      const mine = device?.sessionId === id ? device : undefined;

      try {
        if (action === "devices") {
          const inventory = await devices(current.abort.signal);

          if (active !== current || current.expires <= Date.now()) {
            return null;
          }

          const attached =
            device?.sessionId === id && device.ready ? device.id : null;

          return {
            attached,
            devices: inventory,
            refused: approvals.refused(id),
            selected:
              attached ??
              (selection?.owner === current.owner ? selection.id : null),
          };
        }

        if (
          action === "connect" &&
          typeof value === "string" &&
          UDID.test(value) &&
          !device
        ) {
          if (await connect(id, value)) {
            selection = { id: value, owner: current.owner };

            return true;
          }

          return false;
        }

        if (action === "frame") {
          const video = mine?.video;

          if (!(video?.at && Date.now() - video.at < 2000 && mine.dimensions)) {
            return null;
          }

          const bytes = Buffer.concat(video.chunks, video.size);
          const reset = video.reset;
          video.chunks = [];
          video.size = 0;
          video.reset = false;

          return { bytes, control: controlOf(id), reset, ...mine.dimensions };
        }

        if (
          action === "input" &&
          validSimulatorInput(value) &&
          mine?.ready &&
          controlOf(id) !== "agent" &&
          window.isFocused()
        ) {
          return await sendInput(mine, value);
        }
      } catch {
        if (active === current) {
          close();
        }
      }

      return null;
    }
  );
}
