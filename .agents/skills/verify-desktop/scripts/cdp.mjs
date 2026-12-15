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

function send(method, params = {}) {
  const id = ++nextId;
  ws.send(JSON.stringify({ id, method, params }));

  return new Promise((resolve) => {
    const onMessage = (event) => {
      const message = JSON.parse(event.data);

      if (message.id === id) {
        ws.removeEventListener("message", onMessage);
        resolve(message);
      }
    };

    ws.addEventListener("message", onMessage);
  });
}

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
  const failure = result?.exceptionDetails;

  console.log(
    JSON.stringify(
      failure
        ? { exception: failure.exception?.description ?? failure.text }
        : result?.result?.value,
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

ws.close();
