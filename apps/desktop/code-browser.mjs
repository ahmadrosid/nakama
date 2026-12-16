import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// One live browser per local Code window. Chrome and agent-browser use pipes.
export function installCodeBrowserPanel(window, child, origin, executable) {
  let browser;

  const dispose = async () => {
    const closing = browser;
    browser = undefined;
    await closing?.close();
  };

  window.on("closed", () => void dispose().catch(console.error));
  window.webContents.on(
    "render-process-gone",
    () => void dispose().catch(console.error)
  );
  window.webContents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) {
      void dispose().catch(console.error);
    }
  });
  child.once("exit", () => void dispose().catch(console.error));

  function click(target, x, y) {
    if (
      ![x, y].every(
        (value) => Number.isFinite(value) && value >= 0 && value <= 4096
      )
    ) {
      throw new Error("Select a point in the browser.");
    }

    return target.run(async (command) => {
      for (const eventType of ["mousePressed", "mouseReleased"]) {
        await command("mouse", {
          button: "left",
          clickCount: 1,
          eventType,
          x,
          y,
        });
      }
    });
  }

  function type(target, text) {
    if (
      Object.prototype.toString.call(text) !== "[object String]" ||
      !text ||
      text.length > 1024
    ) {
      throw new Error("Enter up to 1024 characters.");
    }

    return target.run((command) => command("inserttext", { text }));
  }

  function clickRef(target, ref) {
    if (
      Object.prototype.toString.call(ref) !== "[object String]" ||
      !/^@?e\d{1,6}$/.test(ref)
    ) {
      throw new Error("Use a ref from the latest snapshot, such as @e3.");
    }

    const selector = ref.startsWith("@") ? ref : `@${ref}`;

    return target.run((command) => command("click", { selector }));
  }

  function press(target, key) {
    if (!EDIT_KEYS.has(key)) {
      throw new Error("Press an editing key.");
    }

    return target.run((command) => command("press", { key }));
  }

  const onAgentRequest = async (message) => {
    if (message?.type !== "code-browser-command") {
      return;
    }

    const reply = { id: message.id, type: "code-browser-result" };

    try {
      const target = browser;

      if (
        !target ||
        target.id !== message.sessionId ||
        target.owner !== "agent"
      ) {
        throw new Error("The browser is unavailable or under manual control.");
      }

      switch (message.action) {
        case "snapshot": {
          const data = await target.run((command) => command("snapshot"));

          reply.result = String(data.snapshot ?? "").slice(0, 16_000);
          break;
        }

        case "click":
          await (message.ref === undefined
            ? click(target, message.x, message.y)
            : clickRef(target, message.ref));
          reply.result = "Clicked";
          break;
        case "type":
          await type(target, message.text);
          reply.result = "Text entered";
          break;
        default:
          throw new Error("Unknown browser action.");
      }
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
  };

  child.on("message", onAgentRequest);
  window.on("closed", () => child.off("message", onAgentRequest));

  window.webContents.ipc.handle(
    "nakama:code-browser",
    async (event, action, id, value) => {
      if (
        event.senderFrame !== window.webContents.mainFrame ||
        new URL(event.senderFrame.url).origin !== origin ||
        Object.prototype.toString.call(id) !== "[object String]" ||
        !/^[a-zA-Z0-9_-]{1,100}$/.test(id)
      ) {
        throw new Error("The Code session does not own this browser.");
      }

      if (action === "open") {
        if (
          browser ||
          Object.prototype.toString.call(value) !== "[object String]" ||
          value.length > 2048
        ) {
          throw new Error("Close the current browser before opening another.");
        }

        const url = new URL(value);

        if (
          url.protocol !== "http:" ||
          url.hostname !== "127.0.0.1" ||
          !url.port ||
          url.port === new URL(origin).port ||
          url.username ||
          url.password
        ) {
          throw new Error(
            "Enter an HTTP preview URL on 127.0.0.1 with a port."
          );
        }

        const opening = startPrivateBrowser(executable, url, id);
        browser = opening;
        void opening.closed.then(() => {
          if (browser === opening) {
            browser = undefined;
          }
        });

        try {
          await opening.run((command) =>
            command("navigate", { url: url.href })
          );
        } catch (error) {
          if (browser === opening) {
            await dispose();
          }

          throw error;
        }

        return;
      }

      const target = browser;

      if (!target || target.id !== id) {
        if (action === "close") {
          return;
        }

        throw new Error("The Code session does not own this browser.");
      }

      switch (action) {
        case "close":
          return dispose();
        case "frame":
          return target.frame();
        case "take":
          return target.transfer("agent", "user");
        case "hand-back":
          return target.transfer("user", "agent");
        case "input":
          if (target.owner !== "user") {
            throw new Error("Take control before using the browser.");
          }

          if (Object.prototype.toString.call(value) === "[object String]") {
            return type(target, value);
          }

          return value?.key === undefined
            ? click(target, value?.x, value?.y)
            : press(target, value.key);
        default:
          throw new Error("Unknown browser panel action.");
      }
    }
  );
}

const EDIT_KEYS = new Set([
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "Backspace",
  "Delete",
  // Enter is left out: a screenshot after it can hang the driver.
  "Escape",
  "Tab",
]);

const PACKAGED_BROWSER_LIFETIME = 10 * 60 * 1000;

// The first navigation launches Chrome and connects to its DevTools pipe.
const BROWSER_STARTUP_TIMEOUT_MS = 35_000;

const BROWSER_COMMAND_TIMEOUT_MS = 12_000;

const MAX_REPLY_BYTES = 2 * 1024 * 1024;

function startPrivateBrowser(executable, url, id) {
  const directory = mkdtempSync(join(tmpdir(), "nakama-code-browser-"));
  const screenshot = join(directory, "frame.jpg");

  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith("AGENT_BROWSER_")
    )
  );

  const child = spawn(executable, ["private-stdio"], {
    cwd: directory,
    env: {
      ...env,
      // No GPU: headless Chrome on macOS can hold the first screenshot ~10 s
      // while its GPU process starts. Frames are small JPEGs, so software
      // drawing is enough.
      AGENT_BROWSER_ARGS:
        "--disable-gpu,--force-webrtc-ip-handling-policy=disable_non_proxied_udp,--host-resolver-rules=MAP blocked.invalid ~NOTFOUND",
      AGENT_BROWSER_NO_WEBMCP: "1",
      AGENT_BROWSER_PROXY: "http://blocked.invalid:80",
      AGENT_BROWSER_PROXY_BYPASS: `<-loopback>;${url.host}`,
      AGENT_BROWSER_SOCKET_DIR: directory,
    },
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
  });

  let sequence = 0;
  let pending;
  let buffer = "";
  let active;
  let capturing;
  let stopping;
  let closing;
  let owner = "agent";
  const exited = new Promise((resolve) => child.once("close", resolve));

  const lifetime = setTimeout(
    () => void close().catch(console.error),
    PACKAGED_BROWSER_LIFETIME
  );

  lifetime.unref();

  const rejectPending = (error) => pending?.reject(error);
  child.on("error", rejectPending);
  child.stdin.on("error", rejectPending);
  child.once("close", () => {
    rejectPending(new Error("The private browser stopped."));
    void close().catch(console.error);
  });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;

    if (Buffer.byteLength(buffer) > MAX_REPLY_BYTES) {
      buffer = "";
      rejectPending(new Error("The browser response was too large."));

      return;
    }

    for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);

      try {
        const response = JSON.parse(line);

        if (!pending || response.id !== pending.id) {
          throw new Error("Unexpected browser response.");
        }

        if (response.success) {
          pending.resolve(response.data);
        } else {
          pending.reject(new Error("The browser command failed."));
        }
      } catch (error) {
        rejectPending(error);
      }
    }
  });

  async function command(action, fields = {}) {
    const requestId = String(++sequence);

    const timeout = setTimeout(
      () => {
        rejectPending(new Error("The browser did not respond in time."));
        void close().catch(console.error);
      },
      action === "navigate"
        ? BROWSER_STARTUP_TIMEOUT_MS
        : BROWSER_COMMAND_TIMEOUT_MS
    );

    try {
      return await new Promise((resolve, reject) => {
        pending = { id: requestId, reject, resolve };
        child.stdin.write(
          JSON.stringify({ ...fields, action, id: requestId }) + "\n"
        );
      });
    } finally {
      clearTimeout(timeout);
      pending = undefined;
    }
  }

  function run(action) {
    if (closing || stopping || active) {
      throw new Error("The browser is busy or closed.");
    }

    const current = Promise.resolve(capturing)
      .catch(console.error)
      .then(() => {
        if (closing || stopping) {
          throw new Error("The browser is closed.");
        }

        return action(command);
      });

    active = current;

    return current.finally(() => {
      active = undefined;
    });
  }

  function frame() {
    if (closing || stopping) {
      throw new Error("The browser is closed.");
    }

    if (active) {
      return null;
    }

    if (capturing) {
      return capturing;
    }

    capturing = (async () => {
      await command("screenshot", {
        format: "jpeg",
        path: screenshot,
        quality: 65,
      });

      if ((await stat(screenshot)).size > MAX_REPLY_BYTES) {
        throw new Error("The browser frame is too large.");
      }

      return `data:image/jpeg;base64,${(await readFile(screenshot)).toString("base64")}`;
    })().finally(() => {
      capturing = undefined;
    });

    return capturing;
  }

  async function transfer(from, to) {
    if (owner !== from || closing || stopping) {
      throw new Error("The browser control changed.");
    }

    owner = "transferring";
    await Promise.allSettled([active, capturing]);

    if (closing || stopping) {
      throw new Error("The browser is closed.");
    }

    owner = to;
  }

  // Chrome runs in its own process group, which the patched driver writes
  // here. On Windows the driver's job object ends Chrome with the driver.
  function killChrome() {
    if (process.platform === "win32") {
      return;
    }

    let pgid;

    try {
      pgid = Number(readFileSync(join(directory, "chrome.pgid"), "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") {
        console.error(error);
      }

      return;
    }

    if (!Number.isInteger(pgid) || pgid <= 1) {
      return;
    }

    try {
      process.kill(-pgid, "SIGKILL");
    } catch (error) {
      // macOS answers EPERM for a group with only exited processes left.
      if (error.code !== "ESRCH" && error.code !== "EPERM") {
        console.error(error);
      }
    }
  }

  function close() {
    if (closing) {
      return closing;
    }

    stopping = true;
    owner = "closed";
    clearTimeout(lifetime);
    closing = (async () => {
      // A hung driver gets no more time: Chrome first, then the driver.
      const kill = setTimeout(() => {
        killChrome();
        child.kill("SIGKILL");
      }, 3500);

      try {
        await Promise.allSettled([active, capturing]);
        child.stdin.end();
        await exited;
      } finally {
        clearTimeout(kill);
        // After a clean exit the group is gone; after a crash, Chrome is not.
        killChrome();
        await rm(directory, {
          force: true,
          recursive: true,
          maxRetries: 4,
          retryDelay: 150,
        });
      }
    })();

    return closing;
  }

  return {
    close,
    closed: exited,
    frame,
    id,
    get owner() {
      return owner;
    },
    run,
    transfer,
  };
}
