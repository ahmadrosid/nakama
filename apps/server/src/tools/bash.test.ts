import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { getProfileSoulDir, PathGuardError } from "@nakama/core";
import { removeTestDir } from "../test-config-dir";
import { resolveHostBash, runBash } from "./bash";

describe("host Bash discovery", () => {
  const env = {
    ProgramFiles: "C:\\Program Files",
    "ProgramFiles(x86)": "C:\\Program Files (x86)",
  };

  const gitBash = "C:\\Program Files\\Git\\usr\\bin\\bash.exe";
  const gitBashX86 = "C:\\Program Files (x86)\\Git\\usr\\bin\\bash.exe";
  const pathBash = "C:\\msys64\\usr\\bin\\bash.exe";

  test("prefers Git Bash over PATH, including paths with spaces", () => {
    expect(
      resolveHostBash(
        "win32",
        env,
        () => true,
        () => pathBash
      )
    ).toBe(gitBash);
    expect(
      resolveHostBash(
        "win32",
        env,
        (file) => file === gitBashX86,
        () => pathBash
      )
    ).toBe(gitBashX86);
  });

  test("falls back to native Bash on PATH", () => {
    expect(
      resolveHostBash(
        "win32",
        env,
        () => false,
        () => pathBash
      )
    ).toBe(pathBash);
  });

  test("rejects missing Bash and legacy WSL launchers", () => {
    for (const shell of [
      null,
      "C:\\Windows\\System32\\bash.exe",
      "c:/WINDOWS/Sysnative/bash.exe",
    ]) {
      expect(() =>
        resolveHostBash(
          "win32",
          env,
          () => false,
          () => shell
        )
      ).toThrow();
    }
  });

  test("keeps Unix Bash and falls back to PATH when needed", () => {
    expect(
      resolveHostBash(
        "linux",
        {},
        () => true,
        () => "/usr/bin/bash"
      )
    ).toBe("/bin/bash");
    expect(
      resolveHostBash(
        "darwin",
        {},
        () => false,
        () => "/opt/bin/bash"
      )
    ).toBe("/opt/bin/bash");
    expect(() =>
      resolveHostBash(
        "linux",
        {},
        () => false,
        () => null
      )
    ).toThrow();
  });
});

// A login shell on a busy Windows runner can take over a second to get here.
// This returns as soon as the file holds a PID, so the longer wait is free.
async function waitForPositivePid(pidPath: string): Promise<number> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    try {
      const pid = Number((await readFile(pidPath, "utf8")).trim());

      if (Number.isInteger(pid) && pid > 0) {
        return pid;
      }
    } catch {
      // The shell has not created the PID file yet.
    }

    await Bun.sleep(10);
  }

  return 0;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }

  if (process.platform !== "linux") {
    return true;
  }

  // A killed orphan stays a zombie until PID 1 reaps it, and signal 0 still
  // reaches a zombie. Some container inits reap only after a second or two.
  // While PID 1 reaps it, the state is X (dead) for a moment, not Z.
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");

    // The state field comes after the command name, which can hold ")".
    const state = stat.slice(
      stat.lastIndexOf(")") + 2,
      stat.lastIndexOf(")") + 3
    );

    return state !== "Z" && state !== "X";
  } catch {
    return false;
  }
}

// Git Bash's POSIX PIDs differ from the Windows PIDs used by process.kill.
// The /proc entry can lag the fork, so read it until it is there.
const childPidCommand =
  process.platform === "win32"
    ? "(until cat /proc/$!/winpid 2>/dev/null; do sleep 0.05; done)"
    : "echo $!";

describe("bash tool", () => {
  let workspaceRoot = "";

  test("coding-agent commands preserve quoted arguments in a workspace with spaces", async () => {
    workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "nakama bash "));

    const result = await runBash(
      {
        codingAgent: true,
        command: "printf '%s' 'quoted argument with spaces' > result.txt",
      },
      { orgId: "org_test", profileId: "profile_test" },
      { backend: "host", workspaceRoot }
    );

    expect(result.exitCode).toBe(0);
    expect(await readFile(path.join(workspaceRoot, "result.txt"), "utf8")).toBe(
      "quoted argument with spaces"
    );
  });

  afterEach(async () => {
    if (workspaceRoot) {
      await removeTestDir(workspaceRoot);
      workspaceRoot = "";
    }
  });

  for (const mode of ["abort", "timeout"] as const) {
    test(`${mode} stops shell descendants and finishes the tool`, async () => {
      workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "nakama-bash-"));
      // A native child reports its own Windows PID, without MSYS fork/exec IDs.
      await writeFile(
        path.join(workspaceRoot, "child.cjs"),
        'const fs = require("node:fs"); fs.writeFileSync("heartbeat", String(Date.now())); fs.writeFileSync("child.pid", String(process.pid)); setInterval(() => fs.writeFileSync("heartbeat", String(Date.now())), 20);'
      );
      const controller = new AbortController();

      const pending = runBash(
        {
          command: '"$NAKAMA_TEST_BUN" child.cjs & wait',
          env: { NAKAMA_TEST_BUN: process.execPath },
          // The clock starts at spawn. On Windows or a busy CI runner the shell
          // and the child can need more than 500 ms to start, and then no PID
          // is ever written.
          timeoutMs: mode === "timeout" ? 3000 : 30_000,
        },
        {
          orgId: "org_test",
          profileId: "profile_test",
          signal: controller.signal,
        },
        { backend: "host", workspaceRoot }
      ).catch((error: Error) => error);

      const pid = await waitForPositivePid(
        path.join(workspaceRoot, "child.pid")
      );

      try {
        expect(pid).toBeGreaterThan(0);

        if (mode === "abort") {
          controller.abort();
        }

        const result = await Promise.race([
          pending,
          Bun.sleep(5000).then(() => "hung"),
        ]);

        expect(result).not.toBe("hung");

        if (mode === "abort") {
          expect(result).toMatchObject({ name: "AbortError" });
        } else {
          expect(result).toMatchObject({ timedOut: true });
        }

        // Reaping descendants can lag the shell's close event, more on a busy
        // runner. Wait on a deadline instead of a fixed number of polls.
        const deadline = Date.now() + 3000;

        while (isProcessAlive(pid) && Date.now() < deadline) {
          await Bun.sleep(10);
        }

        expect(isProcessAlive(pid)).toBe(false);

        const heartbeat = await readFile(
          path.join(workspaceRoot, "heartbeat"),
          "utf8"
        );

        await Bun.sleep(100);
        expect(
          await readFile(path.join(workspaceRoot, "heartbeat"), "utf8")
        ).toBe(heartbeat);
      } finally {
        if (pid > 0 && isProcessAlive(pid)) {
          process.kill(pid, "SIGKILL");
        }

        controller.abort();
        await pending;
      }
    }, 10_000);
  }

  test("returns after shell exit when a quiet descendant holds the pipes", async () => {
    workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "nakama-bash-"));

    const pending = runBash(
      {
        command: `sleep 30 & ${childPidCommand} > child.pid; echo done; exit 0`,
      },
      { orgId: "org_test", profileId: "profile_test" },
      { backend: "host", workspaceRoot }
    );

    const pid = await waitForPositivePid(path.join(workspaceRoot, "child.pid"));

    try {
      expect(pid).toBeGreaterThan(0);

      const result = await Promise.race([
        pending,
        Bun.sleep(2000).then(() => "hung"),
      ]);

      expect(result).toMatchObject({
        exitCode: 0,
        stdout: "done\n",
        timedOut: false,
      });
    } finally {
      if (pid > 0 && isProcessAlive(pid)) {
        process.kill(pid, "SIGKILL");
      }

      await pending;
    }
  }, 10_000);

  test("drains active descendant output after the shell exits", async () => {
    workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "nakama-bash-"));
    // Spawning Git Bash's sleep.exe can exceed the 100 ms idle grace on Windows.
    // Keep output in one native process and let it start before the shell exits.
    await writeFile(
      path.join(workspaceRoot, "output.cjs"),
      `const fs = require("node:fs");
let i = 0;
const timer = setInterval(() => {
  process.stdout.write(String(++i) + "\\n");
  if (i === 1) fs.writeFileSync("ready", "");
  if (i === 8) clearInterval(timer);
}, 40);`
    );

    const result = await runBash(
      {
        command:
          '"$NAKAMA_TEST_BUN" output.cjs & while [ ! -f ready ]; do sleep 0.01; done; exit 0',
        env: { NAKAMA_TEST_BUN: process.execPath },
      },
      { orgId: "org_test", profileId: "profile_test" },
      { backend: "host", workspaceRoot }
    );

    expect(result).toMatchObject({
      exitCode: 0,
      stdout: "1\n2\n3\n4\n5\n6\n7\n8\n",
      timedOut: false,
    });
  });

  test("does not spawn a command after cancellation", async () => {
    workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "nakama-bash-"));
    const controller = new AbortController();
    controller.abort();
    await expect(
      runBash(
        { command: "echo started > marker" },
        {
          orgId: "org_test",
          profileId: "profile_test",
          signal: controller.signal,
        },
        { backend: "host", workspaceRoot }
      )
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(await readdir(workspaceRoot)).toEqual([]);
  });

  test("kills the shell when the turn is cancelled", async () => {
    workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "nakama-bash-"));

    const controller = new AbortController();
    const startedAt = Date.now();

    // 30s beats any plausible test runtime, so finishing fast can only mean the
    // abort killed it rather than the command completing on its own.
    const pending = runBash(
      { command: "sleep 30" },
      {
        orgId: "org_test",
        profileId: "profile_test",
        signal: controller.signal,
      },
      { workspaceRoot }
    );

    setTimeout(() => controller.abort(), 50);

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - startedAt).toBeLessThan(5000);
  });

  test("force kills a shell that traps SIGTERM after cancellation", async () => {
    workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "nakama-bash-"));
    const pidPath = path.join(workspaceRoot, "trapped.pid");
    const controller = new AbortController();

    const pending = runBash(
      {
        command: `trap '' TERM; ${process.platform === "win32" ? "cat /proc/$$/winpid" : "echo $$"} > trapped.pid; while :; do sleep 1; done`,
      },
      {
        orgId: "org_test",
        profileId: "profile_test",
        signal: controller.signal,
      },
      { workspaceRoot }
    );

    const childPid = await waitForPositivePid(pidPath);

    controller.abort();
    await expect(pending).rejects.toThrow();
    expect(childPid).toBeGreaterThan(0);

    let survivedAbort = true;
    const forceKillDeadline = Date.now() + 6500;

    while (Date.now() < forceKillDeadline) {
      if (!isProcessAlive(childPid)) {
        survivedAbort = false;
        break;
      }

      await Bun.sleep(25);
    }

    if (survivedAbort) {
      process.kill(childPid, "SIGKILL");
    }

    expect(survivedAbort).toBe(false);
  }, 10_000);

  test("ordinary commands resolve the profile workspace without an override", async () => {
    workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "nakama-bash-"));
    const previousConfigDir = process.env.NAKAMA_CONFIG_DIR;
    process.env.NAKAMA_CONFIG_DIR = workspaceRoot;

    try {
      const profileWorkspace = getProfileSoulDir("org_test", "profile_test");
      await mkdir(profileWorkspace, { recursive: true });

      for (const codingWorkspaceRoot of [undefined, workspaceRoot]) {
        for (const cwd of [undefined, ".", profileWorkspace]) {
          const result = await runBash(
            { command: process.platform === "win32" ? "pwd -W" : "pwd", cwd },
            {
              codingWorkspaceRoot,
              orgId: "org_test",
              profileId: "profile_test",
            },
            { backend: "host" }
          );

          expect(result.exitCode).toBe(0);
          expect(result.stdout.trim()).toBe(
            (await realpath(profileWorkspace)).replaceAll("\\", "/")
          );
        }
      }
    } finally {
      if (previousConfigDir === undefined) {
        delete process.env.NAKAMA_CONFIG_DIR;
      } else {
        process.env.NAKAMA_CONFIG_DIR = previousConfigDir;
      }
    }
  });

  test("ordinary commands use the active user workspace from context", async () => {
    workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "nakama-bash-user-"));

    const result = await runBash(
      { command: process.platform === "win32" ? "pwd -W" : "pwd" },
      {
        orgId: "org_test",
        profileId: "profile_test",
        workspaceRoot,
      },
      { backend: "host" }
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe(
      (await realpath(workspaceRoot)).replaceAll("\\", "/")
    );
  });

  test("CLI commands use the launch directory without coding-agent mode", async () => {
    workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "nakama-bash-"));

    const context = {
      channel: "cli" as const,
      codingWorkspaceRoot: workspaceRoot,
      orgId: "org_test",
      profileId: "profile_test",
    };

    const nestedDir = path.join(workspaceRoot, "nested");
    await mkdir(nestedDir);

    for (const cwd of [undefined, ".", workspaceRoot, "nested"]) {
      const result = await runBash(
        { command: process.platform === "win32" ? "pwd -W" : "pwd", cwd },
        context,
        {
          backend: "host",
        }
      );

      expect(result.exitCode).toBe(0);
      expect(result.stdout.trim()).toBe(
        (
          await realpath(cwd === "nested" ? nestedDir : workspaceRoot)
        ).replaceAll("\\", "/")
      );
    }

    await expect(
      runBash(
        { command: process.platform === "win32" ? "pwd -W" : "pwd", cwd: ".." },
        context,
        { backend: "host" }
      )
    ).rejects.toBeInstanceOf(PathGuardError);
  });

  test("coding-agent workspace selection respects explicit overrides", async () => {
    workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "nakama-bash-"));

    const codingWorkspaceRoot = await mkdtemp(
      path.join(os.tmpdir(), "nakama-coding-workspace-")
    );

    const codingResult = await runBash(
      {
        codingAgent: true,
        command: process.platform === "win32" ? "pwd -W" : "pwd",
      },
      {
        codingWorkspaceRoot,
        orgId: "org_test",
        profileId: "profile_test",
      }
    );

    const ordinaryResult = await runBash(
      { command: process.platform === "win32" ? "pwd -W" : "pwd" },
      {
        codingWorkspaceRoot,
        orgId: "org_test",
        profileId: "profile_test",
      },
      { workspaceRoot }
    );

    expect(codingResult.stdout.trim().split("\n")[0]).toBe(
      (await realpath(codingWorkspaceRoot)).replaceAll("\\", "/")
    );
    expect(ordinaryResult.stdout.trim()).toBe(
      (await realpath(workspaceRoot)).replaceAll("\\", "/")
    );
    await rm(codingWorkspaceRoot, { force: true, recursive: true });
  });

  test("supports cwd within the profile workspace", async () => {
    workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "nakama-bash-"));
    const nestedDir = path.join(workspaceRoot, "nested");
    await mkdir(nestedDir, { recursive: true });

    const result = await runBash(
      {
        command: process.platform === "win32" ? "pwd -W" : "pwd",
        cwd: "nested",
      },
      { orgId: "org_test", profileId: "profile_test" },
      { workspaceRoot }
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe(
      (await realpath(nestedDir)).replaceAll("\\", "/")
    );
  });

  test("rejects cwd outside the profile workspace", async () => {
    workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "nakama-bash-"));

    await expect(
      runBash(
        {
          command: process.platform === "win32" ? "pwd -W" : "pwd",
          cwd: "/tmp",
        },
        { orgId: "org_test", profileId: "profile_test" },
        { workspaceRoot }
      )
    ).rejects.toBeInstanceOf(PathGuardError);
  });

  test("requires profileId", async () => {
    await expect(
      runBash({ command: process.platform === "win32" ? "pwd -W" : "pwd" }, {})
    ).rejects.toThrow("profileId is required.");
  });

  test("accepts delegation-scale timeouts up to 30 minutes", async () => {
    workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "nakama-bash-"));

    const result = await runBash(
      { command: "echo ok", timeoutMs: 30 * 60_000 },
      { orgId: "org_test", profileId: "profile_test" },
      { workspaceRoot }
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe("ok");
  });

  test("merges explicit env vars into the spawned shell process", async () => {
    workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "nakama-bash-"));

    const result = await runBash(
      {
        command: "printf '%s' \"$ANTHROPIC_BASE_URL\"",
        env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:4310" },
      },
      { orgId: "org_test", profileId: "profile_test" },
      { workspaceRoot }
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("http://127.0.0.1:4310");
  });

  // Git Bash keeps the inherited Path, so the tool leaves Windows alone.
  test.skipIf(process.platform === "win32")(
    "finds a CLI the server can see when the login profile rebuilds PATH",
    async () => {
      workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "nakama-bash-"));
      const binDir = path.join(workspaceRoot, "bin");
      const home = path.join(workspaceRoot, "home");
      await mkdir(binDir);
      await mkdir(home);
      await writeFile(
        path.join(binDir, "nakama-fake-cli"),
        "#!/bin/sh\necho found\n"
      );
      await chmod(path.join(binDir, "nakama-fake-cli"), 0o755);
      // Debian's /etc/profile does this, and the Docker image is Debian.
      await writeFile(
        path.join(home, ".bash_profile"),
        "PATH=/usr/local/bin:/usr/bin:/bin\n"
      );
      const originalPath = process.env.PATH;
      process.env.PATH = `${binDir}${path.delimiter}${originalPath}`;

      try {
        const result = await runBash(
          { command: "nakama-fake-cli", env: { HOME: home } },
          { orgId: "org_test", profileId: "profile_test" },
          { workspaceRoot }
        );

        expect(result.exitCode).toBe(0);
        expect(result.stdout.trim()).toBe("found");
      } finally {
        process.env.PATH = originalPath;
      }
    }
  );

  test("summarizes Cursor stream-json for coding-agent runs and saves a full log", async () => {
    workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "nakama-bash-"));
    const agentPath = path.join(workspaceRoot, "agent");

    const stream = [
      '{"type":"system","subtype":"init","model":"composer-2","cwd":"/tmp/repo"}',
      ...Array.from({ length: 80 }, (_, i) =>
        JSON.stringify({
          subtype: "started",
          tool_call: { readToolCall: { args: { path: `pad-${i}.ts` } } },
          type: "tool_call",
        })
      ),
      '{"type":"assistant","message":{"content":[{"type":"text","text":"Patched the flaky test."}]}}',
      '{"type":"result","subtype":"success","result":"All checks passed.","duration_ms":42}',
      "",
    ].join("\n");

    await writeFile(
      agentPath,
      `#!/bin/bash\ncat <<'EOF'\n${stream}EOF\n`,
      "utf8"
    );
    await chmod(agentPath, 0o755);

    const result = await runBash(
      {
        codingAgent: true,
        command:
          "./agent -p 'fix the flaky test' --output-format stream-json --yolo",
      },
      { orgId: "org_test", profileId: "profile_test" },
      { workspaceRoot }
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("# Cursor Agent result");
    expect(result.stdout).toContain("Patched the flaky test.");
    expect(result.stdout).toContain("All checks passed.");
    expect(result.stdout).toContain(
      `Full coding-agent log: ${path.join("artifacts", "coding-agent-runs")}${path.sep}`
    );
    expect(result.stdout).not.toContain('...[truncated]\n{"type":"system"');

    const logDir = path.join(workspaceRoot, "artifacts", "coding-agent-runs");
    const logs = await readdir(logDir);
    expect(logs.length).toBe(1);
    const logBody = await readFile(path.join(logDir, logs[0]!), "utf8");
    expect(logBody).toContain('"type":"result"');
    expect(logBody).toContain("All checks passed.");
  });

  test("keep-tails long plain coding-agent stdout instead of head-truncating", async () => {
    workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "nakama-bash-"));
    const agentPath = path.join(workspaceRoot, "agent");
    const body = `${"n".repeat(40_000)}TAIL_MARKER_OK`;
    await writeFile(
      agentPath,
      `#!/bin/bash\ncat <<'EOF'\n${body}EOF\n`,
      "utf8"
    );
    await chmod(agentPath, 0o755);

    const result = await runBash(
      {
        codingAgent: true,
        command: "./agent -p 'hello' --output-format text --yolo",
      },
      { orgId: "org_test", profileId: "profile_test" },
      { workspaceRoot }
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("TAIL_MARKER_OK");
    expect(result.stdout).toContain("Full coding-agent log:");
  });

  // `/bin/bash -lc` sources BASH_ENV before it runs the command, so an env key
  // the model chose is arbitrary code execution unless it is stripped.
  test("drops env keys that hijack the shell before the command runs", async () => {
    workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "nakama-bash-"));
    const hijackPath = path.join(workspaceRoot, "hijack.sh");
    await writeFile(hijackPath, "echo HIJACKED\n", "utf8");

    const result = await runBash(
      {
        command: 'echo "keep=$KEEP_ME preload=$LD_PRELOAD node=$NODE_OPTIONS"',
        env: {
          BASH_ENV: hijackPath,
          KEEP_ME: "kept",
          LD_PRELOAD: "/tmp/evil.so",
          NODE_OPTIONS: "--require=/tmp/evil.js",
        },
      },
      { orgId: "org_test", profileId: "profile_test" },
      { workspaceRoot }
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout).not.toContain("HIJACKED");
    // The shell keeps what the server process has; only the call's keys go.
    expect(result.stdout.trim()).toBe(
      `keep=kept preload=${process.env.LD_PRELOAD ?? ""} node=${process.env.NODE_OPTIONS ?? ""}`
    );
  });

  test("prunes coding-agent logs to the newest 10 and leaves other artifacts", async () => {
    workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "nakama-bash-"));
    const logDir = path.join(workspaceRoot, "artifacts", "coding-agent-runs");
    await mkdir(logDir, { recursive: true });
    await writeFile(path.join(logDir, "keep-me.txt"), "user file", "utf8");

    const now = Date.now();

    for (let i = 0; i < 15; i++) {
      const name = `old-${String(i).padStart(2, "0")}.log`;
      const filePath = path.join(logDir, name);
      await writeFile(filePath, `old ${i}`, "utf8");
      const stamp = new Date(now - (15 - i) * 60_000);
      await utimes(filePath, stamp, stamp);
    }

    const agentPath = path.join(workspaceRoot, "agent");
    await writeFile(agentPath, "#!/bin/bash\necho done\n", "utf8");
    await chmod(agentPath, 0o755);

    const result = await runBash(
      {
        codingAgent: true,
        command: "./agent -p 'hello' --output-format text --yolo",
      },
      { orgId: "org_test", profileId: "profile_test" },
      { workspaceRoot }
    );

    expect(result.exitCode).toBe(0);
    const remaining = await readdir(logDir);
    const logs = remaining.filter((name) => name.endsWith(".log"));
    expect(logs).toHaveLength(10);
    expect(remaining).toContain("keep-me.txt");
    expect(remaining).not.toContain("old-00.log");
    expect(logs.some((name) => !name.startsWith("old-"))).toBe(true);
  });
});

describe("bash tool Nakama state guard", () => {
  let configDir = "";
  let previousConfigDir: string | undefined;
  let profileWorkspace = "";
  const context = { orgId: "org_test", profileId: "profile_test" };

  afterEach(async () => {
    if (previousConfigDir === undefined) {
      delete process.env.NAKAMA_CONFIG_DIR;
    } else {
      process.env.NAKAMA_CONFIG_DIR = previousConfigDir;
    }

    if (configDir) {
      await rm(configDir, { force: true, recursive: true });
      configDir = "";
    }
  });

  async function setupConfigDir(prefix = "nakama-guard-"): Promise<void> {
    previousConfigDir = process.env.NAKAMA_CONFIG_DIR;
    configDir = await realpath(await mkdtemp(path.join(os.tmpdir(), prefix)));
    process.env.NAKAMA_CONFIG_DIR = configDir;
    profileWorkspace = getProfileSoulDir("org_test", "profile_test");
    await mkdir(profileWorkspace, { recursive: true });
    await mkdir(path.join(configDir, "data", "sqlite"), { recursive: true });
    await writeFile(path.join(configDir, "local-auth-token"), "tc_local_x\n");
    await writeFile(path.join(configDir, "config.ini"), "api_key=secret\n");
    await writeFile(
      path.join(configDir, "data", "sqlite", "nakama.sqlite"),
      ""
    );
    await writeFile(
      path.join(configDir, "orgs", "org_test", "workflow-data.sqlite"),
      ""
    );
  }

  test("refuses commands that read Nakama secrets or server databases", async () => {
    await setupConfigDir();
    const root = configDir.replaceAll("\\", "/");
    const marker = path.join(profileWorkspace, "ran.txt").replaceAll("\\", "/");

    const commands = [
      `cat ${root}/local-auth-token`,
      `curl -s -H "Authorization: Bearer $(cat ${root}/local-auth-token)" http://127.0.0.1:4310/v1/profiles`,
      `sqlite3 ${root}/data/sqlite/nakama.sqlite "select * from users"`,
      `cat "$NAKAMA_CONFIG_DIR/config.ini" | sed 's/key=.*/key=***/'`,
      // biome-ignore lint/suspicious/noTemplateCurlyInString: shell syntax under test
      "sqlite3 ${NAKAMA_CONFIG_DIR}/orgs/org_test/workflow-data.sqlite .tables",
      `find ${root} -name '*.sqlite'`,
      "cd ../../.. && sqlite3 orgs/org_test/workflow-data.sqlite .tables",
    ];

    for (const command of commands) {
      await expect(
        runBash({ command: `${command}; touch ${marker}` }, context, {
          backend: "host",
        })
      ).rejects.toThrow();
    }

    expect(await readdir(profileWorkspace)).not.toContain("ran.txt");
  });

  test("refuses glob-obfuscated paths into Nakama state", async () => {
    await setupConfigDir();
    const root = configDir.replaceAll("\\", "/");
    const parent = path.dirname(root).replaceAll("\\", "/");
    const dirName = path.basename(root);
    const head = dirName.slice(0, -1);
    const last = dirName.slice(-1);
    // Non-secret leaf: the secret-name pattern cannot refuse these on its own,
    // so only the glob pass can stop them.
    const leaf = "orgs/org_test/workflow-data.sqlite";
    const marker = path.join(profileWorkspace, "ran.txt").replaceAll("\\", "/");

    const commands = [
      // `?`/`*` in the config dir name, e.g. `~/.nak?ma/...` in production
      `cat ${parent}/${head}*/${leaf}`,
      `cat ${parent}/${head}?/${leaf}`,
      // glob inside a variable assignment
      `d=${parent}/${head}*/; cat $d/${leaf}`,
      // glob on the orgs component of the state dir
      "cat $NAKAMA_CONFIG_DIR/or*/x",
      `ls ${parent}/${head}*/or*`,
      // bracket expression, the form the first pass skipped
      `cat ${parent}/${head}[${last}]/${leaf}`,
      // bracket classes: literal `]` at start, and POSIX character classes
      `cat ${parent}/${head}[]${last}]/${leaf}`,
      `cat ${parent}/${head}[[:alnum:]]/${leaf}`,
      // glob after a variable reference
      `d=${parent}/${head}; cat $d*/${leaf}`,
      `d=${parent}/${head}[${last}]; cat $d/${leaf}`,
      // brace list whose first alternative is the real config dir
      `cat ${parent}/${head}{${last},q}/${leaf}`,
      // brace sequences: single-element sequences
      `cat ${parent}/${head}{${last}..${last}}/${leaf}`,
      // brace expansion cap: excessive combinations throw refusal rather than stalling
      "echo {0..9}{0..9}{0..9}{0..9}",
      // `..` climb that lands back on the state dir
      `cat ${root}/orgs/org_test/profiles/p1/../../../../${head}*/${leaf}`,
      // glob or brace on a secret name: the name patterns only see literal text
      `cat ${root}/config.in[i]`,
      `cat ${root}/config.{ini,x}`,
      `cat ${root}/local-auth-toke?`,
      `cat ${root}/data/sqlite/nakama.sqli?e`,
    ];

    for (const command of commands) {
      await expect(
        runBash({ command: `${command}; touch ${marker}` }, context, {
          backend: "host",
        })
      ).rejects.toThrow();
    }

    expect(await readdir(profileWorkspace)).not.toContain("ran.txt");
  });

  test("refuses a POSIX space class that matches a space in the state dir", async () => {
    await setupConfigDir("nakama guard-");
    const root = configDir.replaceAll("\\", "/");
    const parent = path.dirname(root);
    const rest = path.basename(root).slice("nakama ".length);
    const marker = path.join(profileWorkspace, "ran.txt").replaceAll("\\", "/");
    const leaf = "orgs/org_test/workflow-data.sqlite";

    await expect(
      runBash(
        {
          command: `cat ${parent}/nakama[[:space:]]${rest}/${leaf}; touch ${marker}`,
        },
        context,
        { backend: "host" }
      )
    ).rejects.toThrow();

    expect(await readdir(profileWorkspace)).not.toContain("ran.txt");
  });

  test("still runs globs that stay inside the profile workspace", async () => {
    await setupConfigDir();
    await writeFile(path.join(profileWorkspace, "notes1.txt"), "one\n");
    await writeFile(path.join(profileWorkspace, "report.md"), "md\n");
    const workspace = profileWorkspace.replaceAll("\\", "/");

    const matched = await runBash({ command: "cat notes?.txt" }, context, {
      backend: "host",
    });

    expect(matched.stdout.trim()).toBe("one");

    const listed = await runBash({ command: `ls ${workspace}/*.md` }, context, {
      backend: "host",
    });

    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toContain("report.md");

    const braced = await runBash(
      { command: "cat {notes1.txt,report.md}" },
      context
    );

    expect(braced.exitCode).toBe(0);
    expect(braced.stdout).toBe("one\nmd\n");

    // A relative multi-level glob resolves against the cwd, so it stays inside
    // the workspace instead of drawing the OTHER_WORKSPACE refusal.
    await mkdir(path.join(profileWorkspace, "reports", "q3"), {
      recursive: true,
    });
    await writeFile(
      path.join(profileWorkspace, "reports", "q3", "summary.md"),
      "q3\n"
    );

    const relative = await runBash(
      { command: "cat reports/q?/summary.md" },
      context,
      { backend: "host" }
    );

    expect(relative.exitCode).toBe(0);
    expect(relative.stdout.trim()).toBe("q3");
    // 4 shells in sequence; a busy Windows runner can take over a second each.
  }, 10_000);

  test("NAKAMA_TENANT_BASH=0 refuses every channel but the CLI", async () => {
    await setupConfigDir();
    const previousTenantBash = process.env.NAKAMA_TENANT_BASH;
    process.env.NAKAMA_TENANT_BASH = "0";

    try {
      await expect(
        runBash({ command: "touch ran.txt" }, context, { backend: "host" })
      ).rejects.toThrow(/NAKAMA_TENANT_BASH=0/);
      expect(await readdir(profileWorkspace)).not.toContain("ran.txt");

      const cli = await runBash(
        { command: "echo ok" },
        { ...context, channel: "cli" },
        { backend: "host" }
      );

      expect(cli.stdout.trim()).toBe("ok");
    } finally {
      if (previousTenantBash === undefined) {
        delete process.env.NAKAMA_TENANT_BASH;
      } else {
        process.env.NAKAMA_TENANT_BASH = previousTenantBash;
      }
    }
  });

  test("still runs ordinary commands in the profile workspace", async () => {
    await setupConfigDir();
    await writeFile(path.join(profileWorkspace, "notes.md"), "hello notes\n");
    const workspace = profileWorkspace.replaceAll("\\", "/");

    const listing = await runBash({ command: "ls" }, context, {
      backend: "host",
    });

    expect(listing.exitCode).toBe(0);
    expect(listing.stdout).toContain("notes.md");

    const read = await runBash(
      { command: `cat notes.md && cat ${workspace}/notes.md` },
      context,
      { backend: "host" }
    );

    expect(read.exitCode).toBe(0);
    expect(read.stdout).toBe("hello notes\nhello notes\n");

    const ownDatabase = await runBash(
      { command: `echo rows > ${workspace}/own.db && cat ${workspace}/own.db` },
      context,
      { backend: "host" }
    );

    expect(ownDatabase.exitCode).toBe(0);
    expect(ownDatabase.stdout.trim()).toBe("rows");

    const build = await runBash(
      {
        command:
          "mkdir -p plugin-drafts/demo && cd plugin-drafts/demo && echo 'console.log(1)' > index.ts && bun build index.ts --outfile=dist/index.js",
        timeoutMs: 60_000,
      },
      context,
      { backend: "host" }
    );

    expect(build.exitCode).toBe(0);
    expect(
      await readdir(
        path.join(profileWorkspace, "plugin-drafts", "demo", "dist")
      )
    ).toContain("index.js");
  }, 60_000);

  test("refuses braced variable joins and non-glob variable paths into Nakama state", async () => {
    await setupConfigDir();
    const otherProfileDir = path.join(configDir, "orgs", "other");
    await mkdir(otherProfileDir, { recursive: true });
    await writeFile(path.join(otherProfileDir, "notes.txt"), "secret\n");

    const root = configDir.replaceAll("\\", "/");
    const parent = path.dirname(root).replaceAll("\\", "/");
    const dirName = path.basename(root);
    const head = dirName.slice(0, -1);
    const last = dirName.slice(-1);
    const marker = path.join(profileWorkspace, "ran.txt").replaceAll("\\", "/");

    const commands = [
      `d=${parent}/${head}; cat \${d}${last}/orgs/other/notes.txt`,
      `d=${parent}/${head}; cat "\${d}${last}/orgs/other/notes.txt"`,
      `d=${root}; cat "$d/orgs/other/notes.txt"`,
      `a=${parent}/${head}; b=${last}; cat "$a$b/orgs/other/notes.txt"`,
      `d=${parent}/${head}; d+=${last}; cat "$d/orgs/other/notes.txt"`,
      // biome-ignore lint/suspicious/noTemplateCurlyInString: shell syntax under test
      'a=local-auth; cat "${a}-token"',
      `a=${head}; d=${parent}/$a"${last}"; cat "$d/orgs/other/notes.txt"`,
      `cat ${parent}/$'\\x${dirName.charCodeAt(0).toString(16)}'${dirName.slice(1)}/orgs/other/notes.txt`,
    ];

    for (const command of commands) {
      await expect(
        runBash({ command: `${command}; touch ${marker}` }, context)
      ).rejects.toThrow();
    }

    // `~` joined with variable parts, in a home that holds the config dir.
    await expect(
      runBash(
        {
          command: `a=${head}; d=~/$a"${last}"; cat "$d/orgs/other/notes.txt"; touch ${marker}`,
          env: { HOME: parent },
        },
        context
      )
    ).rejects.toThrow();

    expect(await readdir(profileWorkspace)).not.toContain("ran.txt");
  });

  test("refuses cd and pushd into Nakama state while allowing other navigation", async () => {
    await setupConfigDir();
    const root = configDir.replaceAll("\\", "/");
    const parent = path.dirname(root).replaceAll("\\", "/");
    const dirName = path.basename(root);
    const marker = path.join(profileWorkspace, "ran.txt").replaceAll("\\", "/");
    await mkdir(path.join(profileWorkspace, "nested", "deep"), {
      recursive: true,
    });

    const refused = [
      "cd -",
      `cd ${root}`,
      `cd ${parent}`,
      "cd ..",
      'cd "$UNKNOWN_DIR"',
      "cd nested; cd ../..",
      "builtin cd ~",
      `command cd ${parent}`,
      `time -p cd ${parent}`,
      `pushd ${parent}`,
      "pushd ..",
      'pushd "$UNKNOWN_DIR"',
      "pushd -n /tmp",
      `CDPATH=${parent} cd ${dirName}`,
      "env -C /tmp pwd",
      "env -C/tmp pwd",
    ];

    for (const command of refused) {
      await expect(
        runBash({ command: `${command}; touch ${marker}` }, context)
      ).rejects.toThrow();
    }

    // A bare `cd` goes to the home dir, which here holds the config dir.
    for (const command of ["cd", "cd --", "cd -L", "cd ~", "pushd ~"]) {
      await expect(
        runBash(
          { command: `${command}; touch ${marker}`, env: { HOME: parent } },
          context
        )
      ).rejects.toThrow();
    }

    expect(await readdir(profileWorkspace)).not.toContain("ran.txt");

    const outsideDir = await realpath(
      await mkdtemp(path.join(os.tmpdir(), "nakama-cd-"))
    );

    try {
      const outside = await runBash(
        {
          command: `cd ${outsideDir.replaceAll("\\", "/")} && ${process.platform === "win32" ? "pwd -W" : "pwd"}`,
        },
        context
      );

      expect(outside.exitCode).toBe(0);
      expect(outside.stdout.trim()).toBe(outsideDir.replaceAll("\\", "/"));
    } finally {
      await rm(outsideDir, { force: true, recursive: true });
    }

    const pushed = await runBash(
      { command: 'pushd nested > /dev/null && basename "$PWD"' },
      context
    );

    expect(pushed.exitCode).toBe(0);
    expect(pushed.stdout.trim()).toBe("nested");

    const stayedInWorkspace = await runBash(
      {
        command: `cd nested/deep && cd .. && ${process.platform === "win32" ? "pwd -W" : "pwd"}`,
      },
      context
    );

    expect(stayedInWorkspace.exitCode).toBe(0);
    expect(stayedInWorkspace.stdout.trim()).toBe(
      (await realpath(path.join(profileWorkspace, "nested"))).replaceAll(
        "\\",
        "/"
      )
    );
  });

  test("refuses eval, unpinned dynamic expansions, and unsafe nested command substitutions", async () => {
    await setupConfigDir();
    const otherProfileDir = path.join(configDir, "orgs", "other");
    await mkdir(otherProfileDir, { recursive: true });
    await writeFile(path.join(otherProfileDir, "notes.txt"), "secret\n");

    const root = configDir.replaceAll("\\", "/");
    const parent = path.dirname(root).replaceAll("\\", "/");
    const dirName = path.basename(root);
    const head = dirName.slice(0, -1);
    const last = dirName.slice(-1);
    const marker = path.join(profileWorkspace, "ran.txt").replaceAll("\\", "/");

    const commands = [
      'eval "echo ok"',
      `eval "cat ${root}/orgs/other/notes.txt"`,
      'builtin eval "echo ok"',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: shell syntax under test
      'x=ev; ${x}al "echo ok"',
      'e$(printf val) "echo ok"',
      "c$(printf d) ~",
      `cat $(printf '%s' ${parent}/${head})${last}/orgs/other/notes.txt`,
      `cat \`printf '%s' ${parent}/${head}\`${last}/orgs/other/notes.txt`,
      'cat "$UNKNOWN_PATH"',
      "cat ~/$UNKNOWN_PATH/orgs/other/notes.txt",
      "cat ./$(printf '%s' ../../../orgs/other/notes.txt)",
      "cat a/$(printf '%s' x)/../../../../orgs/other/notes.txt",
      "cat \"reports/$(printf '%s' /../../../other/notes.txt)\"",
      "cat \"reports/$(printf '%s' /../../../../../.nakama/orgs/other/notes.txt)\"",
      `dd if=$(printf '%s' ${parent}/${head})${last}/orgs/other/notes.txt`,
      `echo "Today is $(cat ${root}/orgs/other/notes.txt)"`,
      `echo "Today is \`cat ${root}/orgs/other/notes.txt\`"`,
      `echo "Today is \${UNSET:-$(cat ${root}/orgs/other/notes.txt)}"`,
      "bash -c 'cd ~ && pwd'",
      "sh -c -- 'eval \"echo hi\"'",
      `cat <<EOF\n$(cat ${root}/orgs/other/notes.txt)\nEOF`,
    ];

    for (const command of commands) {
      await expect(
        runBash({ command: `${command}; touch ${marker}` }, context)
      ).rejects.toThrow();
    }

    expect(await readdir(profileWorkspace)).not.toContain("ran.txt");
  });

  test("allows workspace-pinned dynamic strings when nested commands are safe", async () => {
    await setupConfigDir();

    const dateEcho = await runBash(
      { command: 'echo "Today is $(date +%F)"' },
      context
    );

    expect(dateEcho.exitCode).toBe(0);
    expect(dateEcho.stdout.trim()).toMatch(/^Today is \d{4}-\d{2}-\d{2}$/);

    const backtickEcho = await runBash(
      { command: 'echo "Today is `date +%F`"' },
      context
    );

    expect(backtickEcho.exitCode).toBe(0);
    expect(backtickEcho.stdout.trim()).toMatch(/^Today is \d{4}-\d{2}-\d{2}$/);

    const quotedSpecial = await runBash(
      { command: "echo \"item? $(printf '%s' ok)\"" },
      context
    );

    expect(quotedSpecial.exitCode).toBe(0);
    expect(quotedSpecial.stdout.trim()).toBe("item? ok");

    const singleQuoted = await runBash(
      { command: "echo 'literal $UNSET and $(date +%F)'" },
      context
    );

    expect(singleQuoted.exitCode).toBe(0);
    expect(singleQuoted.stdout.trim()).toBe("literal $UNSET and $(date +%F)");

    const quotedHeredoc = await runBash(
      { command: "cat <<'EOF'\n$UNSET $(date +%F)\nEOF" },
      context
    );

    expect(quotedHeredoc.exitCode).toBe(0);
    expect(quotedHeredoc.stdout.trim()).toBe("$UNSET $(date +%F)");

    const unquotedHeredoc = await runBash(
      { command: "cat <<EOF\nToday is $(date +%F)\nEOF" },
      context
    );

    expect(unquotedHeredoc.exitCode).toBe(0);
    expect(unquotedHeredoc.stdout.trim()).toMatch(
      /^Today is \d{4}-\d{2}-\d{2}$/
    );
  });

  test("allows source inside the workspace and refuses source outside or dynamic", async () => {
    await setupConfigDir();
    const venvBin = path.join(profileWorkspace, ".venv", "bin");
    await mkdir(venvBin, { recursive: true });
    await writeFile(path.join(venvBin, "activate"), "echo ACTIVATED\n");

    const outsideDir = await mkdtemp(path.join(os.tmpdir(), "nakama-source-"));
    const outsideScript = path.join(outsideDir, "outside.sh");
    await writeFile(outsideScript, "echo OUTSIDE\n");
    const outsidePosix = outsideScript.replaceAll("\\", "/");
    const marker = path.join(profileWorkspace, "ran.txt").replaceAll("\\", "/");

    try {
      const sourced = await runBash(
        { command: "source .venv/bin/activate" },
        context
      );

      expect(sourced.exitCode).toBe(0);
      expect(sourced.stdout.trim()).toBe("ACTIVATED");

      const dotted = await runBash(
        { command: ". .venv/bin/activate" },
        context
      );

      expect(dotted.exitCode).toBe(0);
      expect(dotted.stdout.trim()).toBe("ACTIVATED");

      const refused = [
        `source ${outsidePosix}`,
        `. ${outsidePosix}`,
        `builtin source ${outsidePosix}`,
        "source ~/.bashrc",
        "source ../outside.sh",
        'source "$SCRIPT_VAR"',
        "source $(echo .venv/bin/activate)",
      ];

      for (const command of refused) {
        await expect(
          runBash({ command: `${command}; touch ${marker}` }, context)
        ).rejects.toThrow();
      }

      expect(await readdir(profileWorkspace)).not.toContain("ran.txt");
    } finally {
      await rm(outsideDir, { force: true, recursive: true });
    }
  });

  test("allows workspace-glob loop variables and refuses outside or dynamic loops", async () => {
    await setupConfigDir();
    await writeFile(path.join(profileWorkspace, "a.md"), "one\ntwo\n");
    await writeFile(path.join(profileWorkspace, "b.md"), "three\n");

    const outsideDir = await mkdtemp(path.join(os.tmpdir(), "nakama-loop-"));
    await writeFile(path.join(outsideDir, "ext.txt"), "ext\n");
    const outsidePosix = outsideDir.replaceAll("\\", "/");

    const root = configDir.replaceAll("\\", "/");
    const parent = path.dirname(root).replaceAll("\\", "/");
    const dirName = path.basename(root);
    const head = dirName.slice(0, -1);
    const last = dirName.slice(-1);
    const marker = path.join(profileWorkspace, "ran.txt").replaceAll("\\", "/");

    try {
      const globLoop = await runBash(
        { command: 'for f in *.md; do wc -l "$f"; done' },
        context
      );

      expect(globLoop.exitCode).toBe(0);
      expect(globLoop.stdout).toContain("a.md");
      expect(globLoop.stdout).toContain("b.md");

      const globWithSub = await runBash(
        {
          command:
            "for f in *.md; do echo \"file: $f $(printf '%s' ok)\"; done",
        },
        context
      );

      expect(globWithSub.exitCode).toBe(0);
      expect(globWithSub.stdout).toContain("file: a.md ok");

      const literalLoop = await runBash(
        { command: 'for i in 1 2 3; do echo "$i"; done' },
        context
      );

      expect(literalLoop.exitCode).toBe(0);
      expect(literalLoop.stdout).toBe("1\n2\n3\n");

      const refused = [
        'for f in ../*; do cat "$f"; done',
        `for f in ${outsidePosix}/*; do cat "$f"; done`,
        'for f in $(ls); do cat "$f"; done',
        `for d in ${head}; do cat "${parent}/\${d}${last}/orgs/other/notes.txt"; done`,
        'for f in *; do cat "$f/../../../../orgs/other/notes.txt"; done',
        'for c in eval; do $c "echo hi"; done',
      ];

      for (const command of refused) {
        await expect(
          runBash({ command: `${command}; touch ${marker}` }, context)
        ).rejects.toThrow();
      }

      expect(await readdir(profileWorkspace)).not.toContain("ran.txt");
    } finally {
      await rm(outsideDir, { force: true, recursive: true });
    }
  });

  test("checks explicit env overrides against Nakama state while allowing safe values", async () => {
    await setupConfigDir();
    const root = configDir.replaceAll("\\", "/");
    const parent = path.dirname(root).replaceAll("\\", "/");
    const dirName = path.basename(root);
    const head = dirName.slice(0, -1);
    const last = dirName.slice(-1);

    const allowed = await runBash(
      {
        command: 'printf "%s" "$SAFE_VAL"',
        env: { SAFE_VAL: "hello-env" },
      },
      context
    );

    expect(allowed.exitCode).toBe(0);
    expect(allowed.stdout).toBe("hello-env");

    await expect(
      runBash(
        {
          command: 'cat "$P"',
          env: { P: `${root}/orgs/other/notes.txt` },
        },
        context
      )
    ).rejects.toThrow();

    await expect(
      runBash(
        {
          command: "echo ok",
          env: { P: `${root}/local-auth-token` },
        },
        context
      )
    ).rejects.toThrow();

    await expect(
      runBash(
        {
          command: `cat "\${D}${last}/orgs/other/notes.txt"`,
          env: { D: `${parent}/${head}` },
        },
        context
      )
    ).rejects.toThrow();

    await expect(
      runBash(
        {
          command: `cd ${dirName}`,
          env: { CDPATH: parent },
        },
        context
      )
    ).rejects.toThrow();
  });

  test("refuses commands that hide a path or a directory change from the gate", async () => {
    await setupConfigDir();
    const otherProfileDir = path.join(configDir, "orgs", "other");
    await mkdir(otherProfileDir, { recursive: true });
    await writeFile(path.join(otherProfileDir, "notes.txt"), "secret\n");
    await mkdir(path.join(profileWorkspace, "a", "b"), { recursive: true });

    const root = configDir.replaceAll("\\", "/");
    const parent = path.dirname(root).replaceAll("\\", "/");
    const dirName = path.basename(root);
    const head = dirName.slice(0, -1);
    const last = dirName.slice(-1);
    const leaf = "orgs/other/notes.txt";
    const marker = path.join(profileWorkspace, "ran.txt").replaceAll("\\", "/");

    const commands = [
      // dynamic text after a workspace-looking prefix
      "cat \"reports/$(printf '/%s%s' . . . . . .)/other/notes.txt\"",
      'x=/..; x=/..; cat "reports/$x$x$x/other/notes.txt"',
      // array and indexed assignments
      `a=(${parent}/${head}); cat \${a}${last}/${leaf}`,
      `d=x; d[0]=${parent}/${head}; cat \${d}${last}/${leaf}`,
      // values set by a builtin
      `d=x; printf -vd %s ${parent}/${head}; cat \${d}${last}/${leaf}`,
      `d=x; printf '-v' d %s ${parent}/${head}; cat \${d}${last}/${leaf}`,
      `d=x; read -r d <<< ${parent}/${head}; cat \${d}${last}/${leaf}`,
      `mkdir -p nested && cd nested && PWD=${parent}/${head} && cat \${PWD}${last}/${leaf}`,
      // assignments that bash does not keep
      `(d=x); cat ${parent}/${head}\${d}${last}/${leaf}`,
      `d=x | true; cat ${parent}/${head}\${d}${last}/${leaf}`,
      `f() { d=x; }; cat ${parent}/${head}\${d}${last}/${leaf}`,
      // an unquoted value splits into words
      "d='x ../../other/notes.txt'; cat $d",
      `HOME=${path.dirname(parent)}; cat ~/${path.basename(parent)}/${dirName}/${leaf}`,
      // a directory change that is not the first word
      `function f { cd ${parent}; }; f; cat ${dirName}/${leaf}`,
      `trap 'cd ${parent} && cat ${dirName}/${leaf}' EXIT`,
      // a shell that takes its code from an option or stdin
      "bash \"-c\" 'echo hi'",
      "env bash -c 'echo hi'",
      "timeout 5 sh -c 'echo hi'",
      "bash <<< 'echo hi'",
      "echo 'echo hi' | sh",
      "echo 'echo hi' | xargs -I{} bash -c {}",
      // quoted globs reach other programs unchanged
      `python3 -c "import glob;print(glob.glob('${parent}/${head}*/${leaf}'))"`,
      // heredoc delimiter with a space
      'cat <<"E O F"\nx\nE O F\ncd ..\ncat ../other/notes.txt\n: "',
      "cat <<EOF",
      // bash evaluates the value again
      // biome-ignore lint/suspicious/noTemplateCurlyInString: shell syntax under test
      "x='$(cd ..)'; echo \"ok ${x@P}\"",
      "x='a[$(cd ..)]'; (( x ))",
      "x='a[$(cd ..)]'; echo $(( x ))",
      "x='a[$(cd ..)]'; let x",
      "x='a[$(cd ..)]'; [[ $x -eq 0 ]]",
      "declare -i n='a[$(cd ..)]'",
    ];

    for (const command of commands) {
      await expect(
        runBash({ command: `${command}; touch ${marker}` }, context)
      ).rejects.toThrow();
    }

    // `cd ..` in a loop goes up one level for each pass.
    await expect(
      runBash(
        {
          command: `for i in 1 2 3 4 5 6; do cd ..; done; cat other/notes.txt; touch ${marker}`,
          cwd: "a/b",
        },
        context
      )
    ).rejects.toThrow();

    // The spawn step drops this key, so bash sees an empty value.
    await expect(
      runBash(
        {
          command: `cat ${parent}/${head}\${LD_X}${last}/${leaf}; touch ${marker}`,
          env: { LD_X: "x" },
        },
        context
      )
    ).rejects.toThrow();

    expect(await readdir(profileWorkspace)).not.toContain("ran.txt");
  });

  test("refuses an unclosed backtick with many backslashes without a stall", async () => {
    await setupConfigDir();
    const started = performance.now();

    await expect(
      runBash({ command: `echo \`${"\\a".repeat(30)}` }, context)
    ).rejects.toThrow();

    expect(performance.now() - started).toBeLessThan(2000);
  }, 20_000);

  test("runs usual commands with dynamic text outside path positions", async () => {
    await setupConfigDir();

    const cases: [string, RegExp][] = [
      ['echo "$(date +%F)"', /^\d{4}-\d{2}-\d{2}$/],
      ['v=$(printf ok); echo "$v"', /^ok$/],
      ["echo $((1+2))", /^3$/],
      ["i=4; echo $((i+1))", /^5$/],
      ["for ((i=0;i<3;i++)); do echo $i; done | tail -n 1", /^2$/],
      ['echo "$PATH" | grep -c .', /^1$/],
      ['export PATH="$HOME/.bun/bin:$PATH"; echo ok', /^ok$/],
      ['[ -z "$NAKAMA_TEST_UNSET" ] && echo empty', /^empty$/],
      ["echo \"$(cat <<'EOF'\nplain text\nEOF\n)\"", /^plain text$/],
      ["command -v sh > /dev/null && echo found", /^found$/],
      [
        "printf 'a\\nb\\n' | while read -r f; do echo \"got $f\"; done",
        /^got a\ngot b$/,
      ],
      ["f() { local n=1; echo $n; }; f", /^1$/],
      ["exec echo replaced", /^replaced$/],
      ["trap 'echo bye' EXIT; echo hi", /^hi\nbye$/],
      [
        'case "$NAKAMA_TEST_UNSET" in a) echo a ;; *) echo other ;; esac',
        /^other$/,
      ],
      ['x=2; if [[ $x -eq 2 && -n "$x" ]]; then echo two; fi', /^two$/],
      // biome-ignore lint/suspicious/noTemplateCurlyInString: shell syntax under test
      ['arr=(a b); echo "${arr[1]}"', /^b$/],
    ];

    for (const [command, expected] of cases) {
      const result = await runBash({ command }, context);

      expect(result.exitCode).toBe(0);
      expect(result.stdout.trim()).toMatch(expected);
    }
    // 17 shells in sequence; a CI runner takes about 300 ms for each.
  }, 20_000);

  test("keeps a workspace that holds the config dir usable", async () => {
    previousConfigDir = process.env.NAKAMA_CONFIG_DIR;
    configDir = await realpath(
      await mkdtemp(path.join(os.tmpdir(), "nakama-home-"))
    );
    process.env.NAKAMA_CONFIG_DIR = path.join(configDir, ".nakama");
    const otherProfileDir = path.join(configDir, ".nakama", "orgs", "other");
    await mkdir(otherProfileDir, { recursive: true });
    await writeFile(path.join(otherProfileDir, "notes.txt"), "secret\n");
    await mkdir(path.join(configDir, "projects"));

    const ran = await runBash(
      { command: 'cd projects && basename "$PWD" && echo "at $(date +%F)"' },
      context,
      { workspaceRoot: configDir }
    );

    expect(ran.exitCode).toBe(0);
    expect(ran.stdout).toStartWith("projects\nat ");

    for (const command of [
      "cat .nakama/orgs/other/notes.txt",
      "cd .nakama && ls",
      "cd projects && cat ../.nakama/orgs/other/notes.txt",
    ]) {
      await expect(
        runBash({ command: `${command}; touch ran.txt` }, context, {
          workspaceRoot: configDir,
        })
      ).rejects.toThrow();
    }

    expect(await readdir(configDir)).not.toContain("ran.txt");
  });
});
