import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { chmod, mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  installCodeSimulator,
  validSimulatorInput,
} from "../code-simulator.mjs";
import {
  describeElements,
  findByLabel,
  projectApp,
  TOOLS,
} from "../code-simulator-tools.mjs";

test("the simulator validates normalized points and rejects unbounded or unknown input", () => {
  expect(
    validSimulatorInput({ action: "swipe", payload: [0.2, 0.8, 1, 0] })
  ).toBe(true);
  expect(validSimulatorInput({ action: "tap", payload: [0, Number.NaN] })).toBe(
    false
  );
  expect(validSimulatorInput({ action: "tap", payload: [0, 1.1] })).toBe(false);
  expect(validSimulatorInput({ action: "key", payload: "Escape" })).toBe(false);
  expect(validSimulatorInput({ action: "rotate" })).toBe(true);
  expect(
    validSimulatorInput({ action: "tap", landscape: true, payload: [0.5, 0.5] })
  ).toBe(true);
  expect(
    validSimulatorInput({ action: "tap", landscape: 1, payload: [0.5, 0.5] })
  ).toBe(false);
  expect(
    validSimulatorInput({ action: "text", landscape: true, payload: "a" })
  ).toBe(false);
  expect(validSimulatorInput({ action: "rotate", payload: 90 })).toBe(false);
  expect(
    validSimulatorInput({ action: "text", payload: "é".repeat(129) })
  ).toBe(false);
});

test("simulator requests need a fresh grant from the local server for the same chat", async () => {
  const child = Object.assign(new EventEmitter(), { connected: true });
  const mainFrame = { url: "http://localhost:4310/chat" };
  let handler;

  const window = Object.assign(new EventEmitter(), {
    isMinimized: () => false,
    isVisible: () => true,
    webContents: Object.assign(new EventEmitter(), {
      ipc: {
        handle: (_name, callback) => {
          handler = callback;
        },
      },
      mainFrame,
    }),
  });

  const event = { senderFrame: mainFrame };
  installCodeSimulator(window, "http://localhost:4310", {
    child,
    companion: "/unused",
    helper: "/unused",
  });

  expect(
    await handler({ senderFrame: { url: mainFrame.url } }, "challenge", "one")
  ).toBeNull();
  const challenge = await handler(event, "challenge", "one");

  const grant = {
    challenge,
    orgId: "org",
    sessionId: "one",
    type: "nakama:simulator-grant",
    userId: "user",
  };

  child.emit("message", { ...grant, sessionId: "other" });
  expect(await handler(event, "ready", "one")).toBeNull();

  child.emit("message", grant);
  expect(await handler(event, "ready", "one")).toBe(true);
  expect(await handler(event, "hide", "other")).toBeNull();
  expect(await handler(event, "hide", "one")).toBe(true);
  child.emit("message", grant);
  expect(await handler(event, "hide", "one")).toBeNull();

  const abandoned = await handler(event, "challenge", "one");
  expect(await handler(event, "hide", "one")).toBe(true);
  child.emit("message", { ...grant, challenge: abandoned });
  expect(await handler(event, "hide", "one")).toBeNull();

  const current = await handler(event, "challenge", "one");
  child.emit("message", { ...grant, challenge: current });
  window.webContents.emit("did-start-navigation", { isMainFrame: true });
  expect(await handler(event, "hide", "one")).toBeNull();
  window.emit("closed");
  expect(child.listenerCount("message")).toBe(0);
});

const screen = { height: 874, width: 402 };

const element = (AXLabel, x, y, extra = {}) => ({
  AXLabel,
  enabled: true,
  frame: { height: 40, width: 100, x, y },
  type: "Button",
  ...extra,
});

test("inspect lists visible elements only, and a label must name one of them", () => {
  const elements = [
    element("Add one", 150, 140),
    element("Below", 0, 2000),
    element("Twice", 0, 300),
    element("Twice", 0, 400),
    element(null, 0, 500, { AXValue: "Name", type: "TextField" }),
  ];

  const text = describeElements(elements, screen);
  expect(text).toContain('Button 150,140,100,40 "Add one"');
  expect(text).not.toContain("Below");

  expect(findByLabel(elements, "add one", screen)).toEqual([200, 160]);
  // An empty text field has only its placeholder, as a value.
  expect(findByLabel(elements, "Name", screen)).toEqual([50, 520]);
  expect(() => findByLabel(elements, "Below", screen)).toThrow();
  expect(() => findByLabel(elements, "Twice", screen)).toThrow();
});

test("launch accepts only an app of this project", async () => {
  const base = await mkdtemp(join(tmpdir(), "nakama-app-"));

  try {
    const project = join(base, "project");
    const derived = join(base, "DerivedData");
    const own = join(project, "build/Mine.app");
    const other = join(base, "other/Other.app");
    const built = join(derived, "Mine-abc/Build/Mine.app");
    const foreign = join(derived, "Other-abc/Build/Other.app");

    for (const folder of [own, other, built, foreign]) {
      await mkdir(folder, { recursive: true });
    }

    await mkdir(join(project, "Mine.xcodeproj"));
    await mkdir(join(base, "other/Other.xcodeproj"));

    for (const [folder, workspace] of [
      ["Mine-abc", join(project, "Mine.xcodeproj")],
      ["Other-abc", join(base, "other/Other.xcodeproj")],
    ]) {
      await Bun.write(
        join(derived, folder, "info.plist"),
        `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>WorkspacePath</key><string>${workspace}</string></dict></plist>`
      );
    }

    await symlink(other, join(project, "Link.app"));

    expect(await projectApp(project, "build/Mine.app", derived)).toBe(
      await realpath(own)
    );
    await expect(projectApp(project, other, derived)).rejects.toThrow();
    await expect(projectApp(project, "Link.app", derived)).rejects.toThrow();
    await expect(projectApp(project, "missing.app", derived)).rejects.toThrow();
    await expect(projectApp(project, foreign, derived)).rejects.toThrow();

    // plutil reads the project of a DerivedData folder; only macOS has it.
    if (process.platform === "darwin") {
      expect(await projectApp(project, built, derived)).toEndWith(
        "/Mine-abc/Build/Mine.app"
      );
    }
  } finally {
    await rm(base, { force: true, recursive: true });
  }
});

const UDID = "11111111-1111-4111-8111-111111111111";

// The fake tools are #! scripts, which Windows cannot run. The simulator is
// macOS only.
const deviceTest = test.skipIf(process.platform === "win32");

/** Fake simctl, sips, companion and helper: no simulator runs. */
async function fakeDevice() {
  const base = await mkdtemp(join(tmpdir(), "nakama-fake-"));

  const program = async (name, source) => {
    const file = join(base, name);
    await Bun.write(file, `#!${process.execPath}\n${source}`);
    await chmod(file, 0o755);

    return file;
  };

  const list = {
    devices: {
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [
        {
          deviceTypeIdentifier:
            "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
          isAvailable: true,
          name: "iPhone 17",
          state: "Booted",
          udid: UDID,
        },
      ],
    },
    runtimes: [
      {
        identifier: "com.apple.CoreSimulator.SimRuntime.iOS-27-2",
        isAvailable: true,
        name: "iOS 27.2",
      },
    ],
  };

  const log = join(base, "input.log");
  const saved = { ...TOOLS };

  TOOLS.xcrun = await program(
    "xcrun",
    `const [, action] = process.argv.slice(2);
if (action === "list") console.log(${JSON.stringify(JSON.stringify(list))});
if (action === "io") await Bun.write(process.argv.at(-1), "jpeg");`
  );
  TOOLS.sips = await program(
    "sips",
    `if (process.argv.includes("-g")) console.log("pixelWidth: 1206\\npixelHeight: 2622");`
  );

  const companion = await program(
    "companion",
    `console.log('{"grpc_path":"x"}'); setInterval(() => {}, 1000);`
  );

  const helper = await program(
    "helper",
    `import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
console.log('{"width":402,"height":874}');
createInterface({ input: process.stdin }).on("line", (line) => {
  appendFileSync(${JSON.stringify(log)}, line + "\\n");
  console.log('{"ok":true}');
});`
  );

  return {
    companion,
    helper,
    inputs: async () =>
      (await Bun.file(log).exists()) ? (await Bun.file(log).text()).trim() : "",
    restore: async () => {
      Object.assign(TOOLS, saved);
      await rm(base, { force: true, recursive: true });
    },
  };
}

/** The desktop app around the fake device: agent calls, panel calls, grants. */
function fakeApp(fake, ask) {
  const child = Object.assign(new EventEmitter(), {
    connected: true,
    send: (reply) => child.emit("reply", reply),
  });

  const mainFrame = { url: "http://localhost:4310/chat" };
  const opened = [];
  let handler;

  const window = Object.assign(new EventEmitter(), {
    isFocused: () => false,
    isMinimized: () => false,
    isVisible: () => true,
    webContents: Object.assign(new EventEmitter(), {
      ipc: {
        handle: (_name, callback) => {
          handler = callback;
        },
      },
      mainFrame,
      send: (_channel, sessionId) => opened.push(sessionId),
    }),
  });

  let sequence = 0;

  const agent = (sessionId, action, fields = {}) =>
    new Promise((resolve) => {
      const id = String(++sequence);

      const onReply = (reply) => {
        if (reply.id === id) {
          child.off("reply", onReply);
          resolve(reply);
        }
      };

      child.on("reply", onReply);
      child.emit("message", {
        action,
        fields: { root: tmpdir(), ...fields },
        id,
        sessionId,
        type: "code-simulator-command",
      });
    });

  const panel = (action, value) =>
    handler({ senderFrame: mainFrame }, action, "one", value);

  const grant = async () =>
    child.emit("message", {
      challenge: await panel("challenge"),
      orgId: "org",
      sessionId: "one",
      type: "nakama:simulator-grant",
      userId: "user",
    });

  const endTurn = () =>
    child.emit("message", {
      sessionId: "one",
      type: "code-simulator-turn-ended",
    });

  installCodeSimulator(window, "http://localhost:4310", {
    ask,
    child,
    companion: fake.companion,
    helper: fake.helper,
  });

  return { agent, endTurn, grant, opened, panel, window };
}

deviceTest(
  "the agent holds the simulator until its turn ends, and the person can take control",
  async () => {
    const fake = await fakeDevice();

    const { agent, endTurn, grant, opened, panel, window } = fakeApp(fake);

    try {
      expect((await agent("one", "tap", { x: 1, y: 1 })).error).toBeDefined();

      const launched = await agent("one", "launch");
      expect(launched.error).toBeUndefined();
      expect(launched.image).toBe(Buffer.from("jpeg").toString("base64"));
      expect(opened).toContain("one");
      expect(await panel("agent")).toBe(true);

      // The panel is not open, and the window is not in front.
      window.emit("hide");
      await agent("one", "tap", { x: 201, y: 437 });
      expect(await fake.inputs()).toBe('["tap",[0.5,0.5]]');

      expect((await agent("two", "launch")).error).toContain("another chat");

      await grant();
      expect((await panel("devices")).attached).toBe(UDID);
      expect(await panel("take")).toBe(true);
      expect((await agent("one", "home")).error).toContain("control");
      expect((await agent("one", "screenshot")).error).toBeUndefined();

      // The turn ends with the panel open: the phone stays, and so does control.
      endTurn();
      expect((await panel("devices")).attached).toBe(UDID);
      expect((await agent("one", "home")).error).toContain("control");
      expect(await panel("hand-back")).toBe(true);
      expect((await agent("one", "home")).error).toBeUndefined();

      // Neither holds it: the phone is let go, and another chat can take it.
      await panel("hide");
      endTurn();
      expect((await agent("one", "home")).error).toContain("launch");
      expect((await agent("two", "launch")).error).toBeUndefined();
    } finally {
      window.emit("closed");
      await Bun.sleep(50);
      await fake.restore();
    }
  },
  20_000
);

deviceTest(
  "a coding agent builds and launches only after the person allows it, once per chat",
  async () => {
    const fake = await fakeDevice();
    const answers = [];

    const { agent, grant, panel, window } = fakeApp(
      fake,
      () => new Promise((resolve) => answers.push(resolve))
    );

    const claude = { codingAgent: "Claude Code" };

    try {
      await grant();

      const calls = [
        agent("one", "build", claude),
        agent("one", "build", claude),
        agent("one", "launch", claude),
      ];

      await Bun.sleep(100);
      expect(answers).toHaveLength(1);

      // The panel cannot answer for the open dialog.
      expect(await panel("allow")).toBe(false);
      answers[0](false);

      for (const reply of await Promise.all(calls)) {
        expect(reply.error).toBeDefined();
        expect(reply.device).toBeUndefined();
      }

      // The refusal stays, without a new dialog.
      expect((await agent("one", "launch", claude)).error).toBeDefined();
      expect(answers).toHaveLength(1);
      expect((await panel("devices")).refused).toBe("Claude Code");

      expect(await panel("allow")).toBe(true);
      expect((await panel("devices")).refused).toBeNull();
      expect((await agent("one", "build", claude)).device).toBe(UDID);
      expect((await agent("one", "launch", claude)).image).toBeDefined();
      expect(answers).toHaveLength(1);

      // Another chat asks for itself.
      const other = agent("two", "build", claude);
      await Bun.sleep(50);
      expect(answers).toHaveLength(2);
      answers[1](true);
      expect((await other).device).toBe(UDID);
    } finally {
      window.emit("closed");
      await Bun.sleep(50);
      await fake.restore();
    }
  },
  20_000
);
