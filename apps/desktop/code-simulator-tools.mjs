import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

export const exec = promisify(execFile);

export const UDID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const MAX_INSPECT_LINES = 200;

/** Apple's programs. Tests put their own in place. */
export const TOOLS = { sips: "/usr/bin/sips", xcrun: "/usr/bin/xcrun" };

/** The iPhone simulators that can run, 100 at most. */
export async function devices(signal) {
  const { stdout } = await exec(TOOLS.xcrun, ["simctl", "list", "-j"], {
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

export async function simctl(args, { signal, timeout = 30_000 }) {
  try {
    const { stdout } = await exec(TOOLS.xcrun, ["simctl", ...args], {
      maxBuffer: 256 * 1024,
      signal,
      timeout,
    });

    return stdout;
  } catch (error) {
    throw new Error(
      String(error.stderr || error.message)
        .trim()
        .slice(-500),
      { cause: error }
    );
  }
}

function isInside(root, path) {
  const rest = relative(root, path);

  return rest !== "" && rest.split(sep)[0] !== ".." && !isAbsolute(rest);
}

/** The build folder that Xcode keeps for a project in `root`, if `app` is in one. */
async function isDerivedFrom(root, app, derivedData) {
  const base = await realpath(derivedData).catch(() => null);

  if (!(base && isInside(base, app))) {
    return false;
  }

  const folder = relative(base, app).split(sep)[0];

  try {
    const { stdout } = await exec("/usr/bin/plutil", [
      "-extract",
      "WorkspacePath",
      "raw",
      join(base, folder, "info.plist"),
    ]);

    return isInside(root, await realpath(stdout.trim()));
  } catch {
    return false;
  }
}

/** The real path of a built app of this project. Any other path is refused. */
export async function projectApp(
  root,
  app,
  derivedData = join(homedir(), "Library/Developer/Xcode/DerivedData")
) {
  const project = await realpath(root);
  const path = await realpath(resolve(project, app)).catch(() => null);

  if (!(path?.endsWith(".app") && (await stat(path)).isDirectory())) {
    throw new Error("No built .app folder is at this path.");
  }

  if (
    !(
      isInside(project, path) ||
      (await isDerivedFrom(project, path, derivedData))
    )
  ) {
    throw new Error(
      "Launch only an app built from this project: in its folder or in its Xcode DerivedData."
    );
  }

  return path;
}

/** The elements on the screen, one per line, with frames in points. */
export function describeElements(elements, { width, height }) {
  const lines = [];

  for (const { AXLabel, AXValue, enabled, frame, type } of elements) {
    const visible =
      frame.width > 0 &&
      frame.height > 0 &&
      frame.x < width &&
      frame.y < height &&
      frame.x + frame.width > 0 &&
      frame.y + frame.height > 0;

    if (!(visible && (AXLabel || AXValue))) {
      continue;
    }

    lines.push(
      [
        type ?? "-",
        [frame.x, frame.y, frame.width, frame.height].map(Math.round).join(","),
        enabled === false ? "disabled" : "",
        AXLabel ? JSON.stringify(AXLabel) : "",
        AXValue ? `=${JSON.stringify(AXValue)}` : "",
      ]
        .filter(Boolean)
        .join(" ")
    );
  }

  return lines.length > MAX_INSPECT_LINES
    ? [
        ...lines.slice(0, MAX_INSPECT_LINES),
        `[${lines.length - MAX_INSPECT_LINES} more elements left out]`,
      ].join("\n")
    : lines.join("\n");
}

/**
 * The center of the one visible element with this label, or an error. A text
 * field often has only a value, such as its placeholder.
 */
export function findByLabel(elements, label, { width, height }) {
  const wanted = label.trim().toLowerCase();

  const centers = elements
    .filter(
      ({ AXLabel, AXValue }) =>
        String(AXLabel || AXValue || "")
          .trim()
          .toLowerCase() === wanted
    )
    .map(({ frame }) => [frame.x + frame.width / 2, frame.y + frame.height / 2])
    .filter(([x, y]) => x >= 0 && y >= 0 && x <= width && y <= height);

  if (centers.length !== 1) {
    throw new Error(
      centers.length
        ? `${centers.length} elements have this label. Tap one by x and y.`
        : "No element on the screen has this label. Inspect the screen first."
    );
  }

  return centers[0];
}

/** The wanted iPhone by name or ID, else the open one, else a booted one. */
export async function pickDevice(wanted, openId, signal) {
  const inventory = await devices(signal);

  const found = wanted
    ? (inventory.find((item) => item.id === wanted) ??
      // The newest iOS version comes last.
      inventory.findLast(
        (item) => item.name.toLowerCase() === wanted.toLowerCase()
      ))
    : (inventory.find((item) => item.id === openId) ??
      inventory.find((item) => item.state === "Booted") ??
      inventory.at(-1));

  if (!found) {
    throw new Error(
      inventory.length
        ? "No iPhone simulator has this name. Use devices to list them."
        : "No iPhone simulator is available. Add one in Xcode."
    );
  }

  return found;
}

/** Waits until a launched app shows something, for 8 s at most. */
export async function firstScreen(inspect, signal) {
  const deadline = Date.now() + 8000;
  let drawn = false;

  while (!drawn && Date.now() < deadline) {
    await sleep(700, undefined, { signal });
    // A starting app may not answer yet. The picture shows what is there.
    drawn = await inspect().then(
      (elements) => elements.some((item) => item.type !== "Application"),
      () => false
    );
  }

  await sleep(300, undefined, { signal });
}
