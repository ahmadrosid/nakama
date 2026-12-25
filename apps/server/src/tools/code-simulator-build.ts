import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import {
  type BackgroundJobAccess,
  isSecretEnvKey,
  type ToolContext,
} from "@nakama/core";
import { z } from "zod";
import { getToolExecutionEnv } from "../lib/ensure-process-path";
import { askDesktop } from "./ask-desktop";

const exec = promisify(execFile);

/** Xcode's build program. Tests put their own in place. */
export const XCODE = { xcodebuild: "/usr/bin/xcodebuild" };

// MCP clients stop a long call, so a longer build answers "running".
const BUILD_WAIT_MS = 40_000;

const POLL_MS = 500;

const MAX_OUTPUT_CHARS = 8000;

interface BuildInput {
  codingAgent?: string;
  device?: string;
  project: string;
  root: string;
  scheme: string;
}

interface BuildResult {
  /** The built .app, for launch. */
  app?: string;
  exitCode: number | null;
  output: string;
}

interface Build {
  done: Promise<BuildResult>;
  jobId?: string;
  jobs: BackgroundJobAccess;
  key: string;
}

/** The build of each chat's turn. It ends with the turn. */
const builds = new Map<string, Build>();

const buildSettingsSchema = z.array(
  z.object({
    buildSettings: z.object({
      FULL_PRODUCT_NAME: z.string().optional(),
      TARGET_BUILD_DIR: z.string().optional(),
      WRAPPER_EXTENSION: z.string().optional(),
    }),
  })
);

/** The real path of an Xcode project or workspace in the chat's project. */
async function projectPath(root: string, project: string): Promise<string> {
  const base = await realpath(root);

  const target = await realpath(path.resolve(base, project)).catch(() => null);
  const relative = target ? path.relative(base, target) : "..";

  if (
    !(target && /\.(?:xcodeproj|xcworkspace)$/.test(target)) ||
    relative.split(path.sep)[0] === ".." ||
    path.isAbsolute(relative) ||
    !(await stat(target)).isDirectory()
  ) {
    throw new Error(
      "project must be a .xcodeproj or .xcworkspace in this project's folder."
    );
  }

  return target;
}

function buildEnv() {
  return Object.fromEntries(
    Object.entries(getToolExecutionEnv()).filter(
      ([key]) => !isSecretEnvKey(key)
    )
  );
}

async function builtApp(args: string[], cwd: string) {
  const { stdout } = await exec(
    XCODE.xcodebuild,
    [...args, "-showBuildSettings", "-json"],
    { cwd, env: buildEnv(), maxBuffer: 8 * 1024 * 1024, timeout: 60_000 }
  );

  const settings = buildSettingsSchema
    .parse(JSON.parse(stdout))
    .find(({ buildSettings }) => buildSettings.WRAPPER_EXTENSION === "app");

  const { FULL_PRODUCT_NAME: name, TARGET_BUILD_DIR: folder } =
    settings?.buildSettings ?? {};

  return name && folder ? path.join(folder, name) : undefined;
}

/** Runs one build to its end and collects its output. */
async function runBuild(
  build: Build,
  args: string[],
  cwd: string,
  sessionId: string
): Promise<BuildResult> {
  const { jobs } = build;

  let state = await jobs.start({
    argv: [XCODE.xcodebuild, ...args, "-quiet", "build"],
    command: `xcodebuild ${path.basename(args[1] ?? "")}`,
    cwd,
    env: buildEnv(),
    // Xcode runs build scripts in process groups of their own. Only a cancel,
    // as with Ctrl-C, ends them too.
    stopSignal: "SIGINT",
  });

  build.jobId = state.id;

  // The turn ended while the build started.
  if (builds.get(sessionId) !== build) {
    await jobs.stop(state.id);
    throw new Error("The build was cancelled.");
  }

  let output = state.output;

  while (state.exitCode === null) {
    await Bun.sleep(POLL_MS);
    state = jobs.output(state.id);
    output = (output + state.output).slice(-MAX_OUTPUT_CHARS);
  }

  return {
    app: state.exitCode === 0 ? await builtApp(args, cwd) : undefined,
    exitCode: state.exitCode,
    output,
  };
}

/**
 * Builds a scheme for one iPhone simulator. The same call again waits for the
 * build that runs. The desktop app asks the person before a coding agent's
 * first build, as a build runs the project's own scripts.
 */
export async function buildForSimulator(
  input: BuildInput,
  context: ToolContext
): Promise<BuildResult | string> {
  const { backgroundJobs: jobs, sessionId } = context;

  if (!(jobs && sessionId)) {
    throw new Error("Builds work only in a desktop Code mode chat.");
  }

  // The permission dialog and the build share one limit per call.
  const deadline = Date.now() + BUILD_WAIT_MS;
  const project = await projectPath(input.root, input.project);
  const key = JSON.stringify([project, input.scheme, input.device]);

  if (!builds.has(sessionId)) {
    const target = await askDesktop(
      "simulator",
      {
        action: "build",
        fields: {
          codingAgent: input.codingAgent,
          device: input.device,
          root: input.root,
        },
      },
      context,
      60_000
    );

    // No device yet: the person has not answered.
    if (!target.device) {
      return target.result;
    }

    context.signal?.throwIfAborted();

    if (!builds.has(sessionId)) {
      const args = [
        project.endsWith(".xcworkspace") ? "-workspace" : "-project",
        project,
        "-scheme",
        input.scheme,
        "-configuration",
        "Debug",
        "-destination",
        `id=${target.device}`,
      ];

      const started = Promise.withResolvers<BuildResult>();
      const build: Build = { done: started.promise, jobs, key };

      builds.set(sessionId, build);
      started.resolve(runBuild(build, args, input.root, sessionId));
      // Its error goes to the call that waits for it, which can come later.
      build.done.catch(() => undefined);
    }
  }

  const build = builds.get(sessionId);

  if (!build || build.key !== key) {
    throw new Error("Another build still runs. Repeat that build to wait.");
  }

  const waited = await Promise.race([
    build.done.finally(() => {
      if (builds.get(sessionId) === build) {
        builds.delete(sessionId);
      }
    }),
    Bun.sleep(Math.max(deadline - Date.now(), 1000)).then(() => null),
  ]);

  return (
    waited ??
    "running: the build is not done. Call build again with the same input to wait for it."
  );
}

/** Stops the build of a turn that is over. */
export function endSimulatorBuild(sessionId: string): void {
  const build = builds.get(sessionId);
  builds.delete(sessionId);

  if (build?.jobId) {
    build.jobs.stop(build.jobId).catch((error) => {
      console.error("Cannot stop the simulator build", error);
    });
  }
}
