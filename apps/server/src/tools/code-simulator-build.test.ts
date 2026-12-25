import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { BackgroundJobs } from "../services/background-jobs";
import { CodeTerminalService } from "../services/code-terminals";
import { buildForSimulator, XCODE } from "./code-simulator-build";
import { endCodeSimulatorTurn } from "./code-simulator-tool";

const saved = {
  connected: Object.getOwnPropertyDescriptor(process, "connected"),
  send: Object.getOwnPropertyDescriptor(process, "send"),
  xcodebuild: XCODE.xcodebuild,
};

interface DesktopAnswer {
  device?: string;
  error?: string;
  result?: string;
}

let root = "";

let terminals: CodeTerminalService;

let turns = 0;

/** The desktop app's answer: a device once the person allowed the build. */
let answer: DesktopAnswer = {};

/** Stands in for xcodebuild. `build` runs as the build itself. */
async function fakeXcode(build: string) {
  XCODE.xcodebuild = path.join(root, "xcodebuild");
  await Bun.write(
    XCODE.xcodebuild,
    `#!/bin/bash
if [[ "$*" == *-showBuildSettings* ]]; then
  echo '[{"buildSettings":{"FULL_PRODUCT_NAME":"App.app","TARGET_BUILD_DIR":"/out","WRAPPER_EXTENSION":"app"}}]'
  exit 0
fi
echo "$@" > "${root}/args"
echo "$$" > "${root}/pid"
${build}
`
  );
  await chmod(XCODE.xcodebuild, 0o755);
}

function build(project = "App.xcodeproj") {
  const jobs = new BackgroundJobs(terminals, {
    canWake: async () => true,
    startTurn: async () => {
      turns += 1;

      return { status: "busy" };
    },
    startWaitMs: 50,
  });

  return buildForSimulator(
    { codingAgent: "Claude Code", project, root, scheme: "App" },
    {
      backgroundJobs: jobs.access({
        channel: "code",
        orgId: "org",
        profileId: "profile",
        sessionId: "chat",
      }),
      channel: "code",
      sessionId: "chat",
    }
  );
}

const started = () => Bun.file(path.join(root, "pid")).exists();

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "nakama-build-")));
  await mkdir(path.join(root, "App.xcodeproj"));
  terminals = new CodeTerminalService();
  turns = 0;
  answer = { device: "UDID", result: "iPhone 17" };

  Object.defineProperty(process, "connected", {
    configurable: true,
    value: true,
  });
  Object.defineProperty(process, "send", {
    configurable: true,
    value: (message: { id?: string }) => {
      queueMicrotask(() =>
        process.emit(
          "message",
          { ...answer, id: message.id, type: "code-simulator-result" },
          undefined
        )
      );

      return true;
    },
  });
});

afterEach(async () => {
  endCodeSimulatorTurn("chat");
  terminals.closeAll();
  XCODE.xcodebuild = saved.xcodebuild;

  for (const key of ["connected", "send"] as const) {
    const old = saved[key];

    if (old) {
      Object.defineProperty(process, key, old);
    } else {
      Reflect.deleteProperty(process, key);
    }
  }

  await rm(root, { force: true, recursive: true });
});

const unix = test.skipIf(process.platform === "win32");

unix("a build returns the .app, or the output of its failure", async () => {
  await fakeXcode("exit 0");
  expect(await build()).toMatchObject({ app: "/out/App.app", exitCode: 0 });
  expect(await Bun.file(path.join(root, "args")).text()).toContain(
    "-destination id=UDID"
  );

  await fakeXcode("echo no such module; exit 65");
  expect(await build()).toMatchObject({
    app: undefined,
    exitCode: 65,
    output: expect.stringMatching(/\S/),
  });
});

unix("nothing is built before the person allows it", async () => {
  await fakeXcode("exit 0");

  answer = { result: "waiting" };
  expect(await build()).toBe("waiting");

  answer = { error: "refused" };
  await expect(build()).rejects.toThrow();
  await Bun.sleep(100);
  expect(await started()).toBe(false);
});

unix("a project outside the chat's folder is refused", async () => {
  await fakeXcode("exit 0");
  const other = await mkdtemp(path.join(tmpdir(), "nakama-other-"));
  await mkdir(path.join(other, "App.xcodeproj"));

  try {
    await expect(build(path.join(other, "App.xcodeproj"))).rejects.toThrow();
    await expect(build(".")).rejects.toThrow();
    expect(await started()).toBe(false);
  } finally {
    await rm(other, { force: true, recursive: true });
  }
});

unix("the end of the turn stops its build and starts no new turn", async () => {
  // Like Xcode: the script has its own process group, and only a cancel ends it.
  await fakeXcode(`set -m
sleep 60 &
script=$!
echo $script > "${root}/script"
trap 'kill $script; exit 130' INT
wait`);

  const result = build().then(
    (value) => value,
    (error: Error) => error
  );

  const deadline = Date.now() + 5000;

  // The fake writes this file last.
  while (
    !(await Bun.file(path.join(root, "script")).exists()) &&
    Date.now() < deadline
  ) {
    await Bun.sleep(20);
  }

  const pid = Number(await Bun.file(path.join(root, "pid")).text());
  expect(() => process.kill(pid, 0)).not.toThrow();

  const script = Number(await Bun.file(path.join(root, "script")).text());
  expect(() => process.kill(script, 0)).not.toThrow();

  // Past the start wait, so the job counts as left running.
  await Bun.sleep(150);
  endCodeSimulatorTurn("chat");
  await result;

  expect(() => process.kill(pid, 0)).toThrow();
  expect(() => process.kill(script, 0)).toThrow();
  await Bun.sleep(200);
  expect(turns).toBe(0);
});
