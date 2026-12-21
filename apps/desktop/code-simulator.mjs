/* oxlint-disable anti-slop/no-runtime-typeof -- Desktop IPC receives untyped values. Validate them before native operations. */
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";

const exec = promisify(execFile);

const UDID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// H.264 bytes not yet pulled by the panel. Past this the panel is behind:
// drop them and let it wait for the next key frame.
const MAX_VIDEO_BACKLOG = 4 * 1024 * 1024;

const GRANT_MS = 8000;

const editingKeys = new Set([
  "Backspace",
  "Delete",
  "Enter",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
]);

async function devices(signal) {
  const { stdout } = await exec("/usr/bin/xcrun", ["simctl", "list", "-j"], {
    maxBuffer: 2 * 1024 * 1024,
    signal,
    timeout: 5000,
  });

  const info = JSON.parse(stdout);
  const result = [];

  for (const runtime of info.runtimes.filter(
    (item) =>
      item.isAvailable &&
      item.identifier.startsWith("com.apple.CoreSimulator.SimRuntime.iOS-")
  )) {
    for (const device of info.devices[runtime.identifier] ?? []) {
      if (
        device.isAvailable &&
        UDID.test(device.udid) &&
        device.deviceTypeIdentifier?.startsWith(
          "com.apple.CoreSimulator.SimDeviceType.iPhone-"
        )
      ) {
        result.push({
          id: device.udid,
          name: device.name,
          runtime: runtime.name,
          state: device.state,
        });
      }
    }
  }

  return result.slice(0, 100);
}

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

function stopChild(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const timer = setTimeout(() => child.kill("SIGKILL"), 350);
    child.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill("SIGTERM");
  });
}

export function installCodeSimulator(
  window,
  origin,
  { child, helper, companion }
) {
  const contents = window.webContents;
  let active;
  let selection;
  let pending;
  let cleanup = Promise.resolve();

  async function disposeCapture(current) {
    await Promise.all([
      stopChild(current.capture),
      stopChild(current.companion),
    ]);

    if (current.directory) {
      try {
        await rm(current.directory, { force: true, recursive: true });
      } catch (error) {
        console.error(
          "Cannot remove the simulator socket directory",
          error.code
        );
      }
    }
  }

  function stopCapture(current) {
    current.abort.abort();
    current.video = null;
    current.reply?.(false);
    cleanup = cleanup.then(() => disposeCapture(current));
  }

  function close(forget = false) {
    pending = undefined;

    if (active) {
      clearTimeout(active.expiry);
      stopCapture(active);
      active = undefined;
    }

    if (forget) {
      selection = undefined;
    }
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

    if (active?.owner !== owner) {
      if (active) {
        clearTimeout(active.expiry);
        stopCapture(active);
      }

      active = { abort: new AbortController(), id: pending.id, owner };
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

  child.on("message", onGrant);
  const invalidate = () => close(true);
  contents.on("did-start-navigation", (details) => {
    if (details.isMainFrame) {
      invalidate();
    }
  });
  contents.on("render-process-gone", invalidate);
  child.once("disconnect", invalidate);
  window.on("minimize", () => close());
  window.on("hide", () => close());
  window.once("closed", () => {
    invalidate();
    child.off("message", onGrant);
    child.off("disconnect", invalidate);
  });

  async function connect(current, id) {
    await cleanup;
    const { signal } = current.abort;

    if (signal.aborted) {
      return false;
    }

    const device = (await devices(signal)).find((item) => item.id === id);

    if (!device) {
      return false;
    }

    await exec("/usr/bin/xcrun", ["simctl", "bootstatus", id, "-b"], {
      maxBuffer: 256 * 1024,
      signal,
      timeout: 120_000,
    });

    if (signal.aborted) {
      return false;
    }

    const directory = await mkdtemp("/tmp/nakama-sim-");

    if (signal.aborted) {
      await rm(directory, { recursive: true, force: true });

      return false;
    }

    current.directory = directory;
    const socket = join(directory, "device.sock");

    const native = spawn(
      companion,
      [
        "--udid",
        id,
        "--grpc-domain-sock",
        socket,
        "--idle-shutdown-time",
        "15",
        "--terminate-offline",
        "YES",
      ],
      {
        stdio: ["ignore", "pipe", "ignore"],
      }
    );

    current.companion = native;

    const ready = await new Promise((resolve) => {
      const timer = setTimeout(() => finish(false), 5000);
      const onError = () => finish(false);
      let output = "";

      const onData = (chunk) => {
        output += chunk;

        if (output.length > 4096) {
          finish(false);
        }

        if (output.includes("\n")) {
          finish(output.includes("grpc_path"));
        }
      };

      function finish(value) {
        clearTimeout(timer);
        native.stdout.off("data", onData);
        native.off("close", onError);
        signal.removeEventListener("abort", onError);
        resolve(value);
      }

      native.once("error", onError);
      native.once("close", onError);
      signal.addEventListener("abort", onError, { once: true });
      native.stdout.on("data", onData);
    });

    if (!ready || signal.aborted) {
      return false;
    }

    const capture = spawn(helper, ["combined", socket, id], {
      stdio: ["pipe", "pipe", "ignore", "pipe"],
    });

    current.capture = capture;

    const onClose = () => {
      if (active === current && !signal.aborted) {
        close();
      }
    };

    native.once("close", onClose);
    capture.once("close", onClose);
    capture.once("error", onClose);
    capture.stdin.on("error", onClose);
    const replies = createInterface({ input: capture.stdout });
    replies.on("line", (line) => {
      if (line.length > 4096) {
        onClose();

        return;
      }

      try {
        const reply = JSON.parse(line);

        if (reply.width && reply.height) {
          current.dimensions = reply;
        } else {
          current.reply?.(reply.ok === true);
        }
      } catch {
        onClose();
      }
    });
    // The H.264 stream, in order. `reset` tells the panel to drop what it
    // has and wait for a key frame.
    const video = { chunks: [], reset: true, size: 0 };
    current.video = video;
    capture.stdio[3].on("data", (chunk) => {
      if (signal.aborted) {
        return;
      }

      if (video.size + chunk.length > MAX_VIDEO_BACKLOG) {
        video.chunks = [];
        video.size = 0;
        video.reset = true;
      }

      video.chunks.push(chunk);
      video.size += chunk.length;
      video.at = Date.now();
    });
    selection = { id, owner: current.owner };

    return true;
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

      try {
        if (action === "devices") {
          const inventory = await devices(current.abort.signal);

          if (active !== current || current.expires <= Date.now()) {
            return null;
          }

          return {
            devices: inventory,
            selected: selection?.owner === current.owner ? selection.id : null,
          };
        }

        if (
          action === "connect" &&
          typeof value === "string" &&
          UDID.test(value) &&
          !current.connecting &&
          !current.capture
        ) {
          current.connecting = true;

          if (await connect(current, value)) {
            return true;
          }

          if (active === current) {
            close();
          }

          return false;
        }

        if (action === "frame") {
          const video = current.video;

          if (
            !(video?.at && Date.now() - video.at < 2000 && current.dimensions)
          ) {
            return null;
          }

          const bytes = Buffer.concat(video.chunks, video.size);
          const reset = video.reset;
          video.chunks = [];
          video.size = 0;
          video.reset = false;

          return { bytes, reset, ...current.dimensions };
        }

        if (
          action === "input" &&
          validSimulatorInput(value) &&
          current.capture &&
          current.dimensions &&
          !current.reply &&
          window.isFocused()
        ) {
          return await new Promise((resolve) => {
            const timer = setTimeout(() => {
              if (active === current) {
                close();
              }
            }, 8000);

            current.reply = (ok) => {
              clearTimeout(timer);
              current.reply = undefined;
              resolve(ok);
            };

            current.capture.stdin.write(
              JSON.stringify(
                value.landscape
                  ? [value.action, value.payload, true]
                  : [value.action, value.payload ?? null]
              ) + "\n"
            );
          });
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
