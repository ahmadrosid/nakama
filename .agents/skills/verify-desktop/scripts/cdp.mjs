// Drives the desktop window over CDP. Port: NAKAMA_DESKTOP_DEBUG_PORT (9339).
// bun cdp.mjs eval '<js>' | evalfront '<js>' | shot <file.png>
const [mode, arg] = process.argv.slice(2);
const port = process.env.NAKAMA_DESKTOP_DEBUG_PORT ?? "9339";
const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = pages.find((entry) => entry.type === "page");

if (!page) {
  throw new Error(`No desktop window on port ${port}.`);
}

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve) => ws.addEventListener("open", resolve, { once: true }));

let nextId = 0;

// A call that gets no answer in this time fails, so the script never hangs.
const TIMEOUT_MS = 30_000;

function send(method, params = {}) {
  const id = ++nextId;
  ws.send(JSON.stringify({ id, method, params }));

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.removeEventListener("message", onMessage);
      reject(new Error(`${method} got no answer in ${TIMEOUT_MS} ms.`));
    }, TIMEOUT_MS);

    const onMessage = (event) => {
      const message = JSON.parse(event.data);

      if (message.id !== id) {
        return;
      }

      clearTimeout(timer);
      ws.removeEventListener("message", onMessage);

      if (message.error) {
        reject(new Error(`${method}: ${message.error.message}`));
      } else {
        resolve(message);
      }
    };

    ws.addEventListener("message", onMessage);
  });
}

try {
  if (mode === "evalfront") {
    await send("Page.bringToFront");
    await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  }

  if (mode === "eval" || mode === "evalfront") {
    const { result } = await send("Runtime.evaluate", {
      awaitPromise: true,
      expression: arg,
      returnByValue: true,
    });
    const failure = result.exceptionDetails;

    console.log(
      JSON.stringify(
        failure
          ? { exception: failure.exception?.description ?? failure.text }
          : result.result?.value,
        null,
        2
      )
    );
  } else if (mode === "shot") {
    const { result } = await send("Page.captureScreenshot", { format: "png" });
    await Bun.write(arg, Buffer.from(result.data, "base64"));
    console.log(`saved ${arg}`);
  } else {
    console.error("Usage: bun cdp.mjs eval|evalfront '<js>' | shot <file.png>");
    process.exitCode = 2;
  }
} finally {
  ws.close();
}
