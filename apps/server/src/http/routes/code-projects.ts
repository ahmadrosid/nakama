import { execFile } from "node:child_process";
import { mkdir, readFile, realpath, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "@hono/zod-openapi";
import {
  type CodeProject,
  type CodeProjectResponse,
  type CodeProjectsResponse,
  getUserConfigDir,
  NakamaApiError,
  writeTextFile,
} from "@nakama/core";
import { getToolExecutionEnv } from "../../lib/ensure-process-path";
import {
  requireActiveOrgIdFromContext,
  requireOrgAdminFromContext,
} from "../org-guards";
import { json, readJson } from "../shared";
import type { HonoApp } from "../types";

// `git init` prints little; keep enough to log a failure.
const GIT_MAX_OUTPUT_BYTES = 1024 * 1024;

const REQUEST_BODY_MAX_BYTES = 16 * 1024;

const GIT_INIT_TIMEOUT_MS = 10_000;

// Scratch folders of one day: scratch-2026-12-21, then -2 and up to this.
const MAX_SCRATCH_FOLDERS_PER_DAY = 100;

// The folder the web app names `~/code`.
export const PROJECTS_DIR_NAME = "code";

const addProjectRequestSchema = z.object({ path: z.string().min(1).max(4096) });

// The projects Code mode shows, in the config folder: `{ projects: [...] }`.
const CODE_PROJECTS_FILE = "code-projects.json";

const MAX_CODE_PROJECTS = 200;

const CODE_PROJECTS_MAX_BYTES = 256 * 1024;

const storedProjectsSchema = z.object({
  projects: z
    .array(z.object({ name: z.string(), path: z.string() }))
    .max(MAX_CODE_PROJECTS),
});

type StoredProject = z.infer<typeof storedProjectsSchema>["projects"][number];

/** Makes `target` a git repository, so the session's Changes panel works. */
function gitInit(target: string) {
  return new Promise<void>((resolve, reject) => {
    execFile(
      "git",
      ["init", "--quiet", "--", target],
      {
        env: getToolExecutionEnv(),
        maxBuffer: GIT_MAX_OUTPUT_BYTES,
        timeout: GIT_INIT_TIMEOUT_MS,
        windowsHide: true,
      },
      (error, _stdout, stderr) => {
        if (!error) {
          resolve();

          return;
        }

        // SAFETY: execFile sets `code` to the exit code, or to an errno name.
        const { code } = error as { code?: number | string };

        if (code === "ENOENT") {
          reject(new NakamaApiError("Git is not installed.", 502));

          return;
        }

        console.error("[code-scratch] git init failed", {
          code,
          killed: error.killed,
          stderr: stderr.slice(-500),
        });
        reject(new NakamaApiError("Git could not set up the folder.", 502));
      }
    );
  });
}

/** Claims a new empty folder in `projectsDir`, named for today. */
async function claimScratchFolder(projectsDir: string) {
  const day = new Date().toISOString().slice(0, 10);

  for (let index = 1; index <= MAX_SCRATCH_FOLDERS_PER_DAY; index += 1) {
    const name = index === 1 ? `scratch-${day}` : `scratch-${day}-${index}`;
    const target = path.join(projectsDir, name);

    try {
      await mkdir(target);

      return { name, path: target };
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error && error.code === "EEXIST")
      ) {
        throw error;
      }
    }
  }

  throw new NakamaApiError(
    `Code mode makes at most ${MAX_SCRATCH_FOLDERS_PER_DAY} scratch folders a day.`,
    409
  );
}

export function homeDir() {
  // Same home lookup as the bash tool: `HOME` first, as the shell sees it.
  return process.env.HOME ? path.resolve(process.env.HOME) : homedir();
}

/** `~/code/nakama` for a folder under the home folder, else the full path. */
export function shownPath(folder: string) {
  const relative = path.relative(homeDir(), folder);

  return relative && !relative.startsWith("..") && !path.isAbsolute(relative)
    ? `~/${relative.split(path.sep).join("/")}`
    : folder;
}

export async function readStoredProjects(): Promise<StoredProject[]> {
  const file = path.join(getUserConfigDir(), CODE_PROJECTS_FILE);
  let raw: string;

  try {
    if ((await stat(file)).size > CODE_PROJECTS_MAX_BYTES) {
      throw new NakamaApiError("The Code mode project list is too large.", 500);
    }

    raw = await readFile(file, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return [];
    }

    throw error;
  }

  let parsed: ReturnType<typeof storedProjectsSchema.safeParse>;

  try {
    parsed = storedProjectsSchema.safeParse(JSON.parse(raw));
  } catch {
    throw new NakamaApiError("The Code mode project list cannot be read.", 500);
  }

  if (!parsed.success) {
    throw new NakamaApiError("The Code mode project list cannot be read.", 500);
  }

  return parsed.data.projects;
}

// The saved Code mode project at this folder, or null. Compares real paths.
export async function findSavedCodeProject(
  folder: string
): Promise<StoredProject | null> {
  const real = await realpath(folder).catch(() => null);

  if (!real) {
    return null;
  }

  for (const project of await readStoredProjects()) {
    if ((await realpath(project.path).catch(() => null)) === real) {
      return project;
    }
  }

  return null;
}

// One server writes the list, so taking turns in this process is enough.
let projectsUpdate: Promise<unknown> = Promise.resolve();

/** Reads, changes and writes the list in turn. `change` returns null to keep it. */
function updateStoredProjects(
  change: (projects: StoredProject[]) => StoredProject[] | null
) {
  const run = projectsUpdate.then(async () => {
    const next = change(await readStoredProjects());

    if (next) {
      await writeTextFile(
        path.join(getUserConfigDir(), CODE_PROJECTS_FILE),
        `${JSON.stringify({ projects: next }, null, 2)}\n`
      );
    }
  });

  // The caller gets this run's error from `run`; the next run must still start.
  projectsUpdate = run.catch(() => undefined);

  return run;
}

export function addStoredProject(project: StoredProject) {
  return updateStoredProjects((projects) => {
    if (projects.some((stored) => stored.path === project.path)) {
      return null;
    }

    if (projects.length >= MAX_CODE_PROJECTS) {
      throw new NakamaApiError(
        `Code mode holds at most ${MAX_CODE_PROJECTS} projects.`,
        409
      );
    }

    return [...projects, project];
  });
}

/** The checked-out branch from `.git/HEAD`, or null when it is detached. */
async function readBranch(folder: string) {
  try {
    const head = await readFile(path.join(folder, ".git", "HEAD"), "utf8");

    return /^ref: refs\/heads\/(.+)$/.exec(head.trim())?.[1] ?? null;
  } catch {
    // A worktree keeps `.git` as a file; its branch is not worth a `git` call.
    return null;
  }
}

export async function toCodeProject(
  project: StoredProject
): Promise<CodeProject> {
  return {
    absolutePath: project.path,
    branch: await readBranch(project.path),
    name: project.name,
    path: shownPath(project.path),
  };
}

/** The Code mode project list: list, add, remove, and start from scratch. */
export function registerCodeProjectRoutes(app: HonoApp): void {
  // The folders on this computer that Code mode shows, so only the desktop
  // app serves it. A folder that is gone or cannot be read is left out.
  app.get("/v1/code/projects", async (c) => {
    requireActiveOrgIdFromContext(c);

    if (process.env.NAKAMA_DESKTOP !== "1") {
      throw new NakamaApiError("Not found", 404);
    }

    const stored = await readStoredProjects();
    const projects: CodeProject[] = [];

    for (const project of stored) {
      try {
        if ((await stat(project.path)).isDirectory()) {
          projects.push(await toCodeProject(project));
        }
      } catch (error) {
        const code =
          error instanceof Error && "code" in error ? error.code : null;

        // One folder that cannot be read must not hide the others.
        if (code !== "ENOENT") {
          console.error("[code-projects] cannot read project folder", { code });
        }
      }
    }

    return json<CodeProjectsResponse>({ projects });
  });

  // Takes a project off the list. The folder on disk stays as it is.
  app.delete("/v1/code/projects", async (c) => {
    requireOrgAdminFromContext(c);

    if (process.env.NAKAMA_DESKTOP !== "1") {
      throw new NakamaApiError("Not found", 404);
    }

    const folder = c.req.query("path");

    if (!folder) {
      throw new NakamaApiError("Name the project folder to remove.", 400);
    }

    await updateStoredProjects((projects) => {
      const next = projects.filter((stored) => stored.path !== folder);

      if (next.length === projects.length) {
        throw new NakamaApiError("That project is not in the list.", 404);
      }

      return next;
    });

    return new Response(null, { status: 204 });
  });

  // Adds a folder the person picked on this computer, so only the desktop app
  // serves it. Adding a folder twice answers with the saved project.
  app.post("/v1/code/projects", async (c) => {
    requireOrgAdminFromContext(c);

    if (process.env.NAKAMA_DESKTOP !== "1") {
      throw new NakamaApiError("Not found", 404);
    }

    const body = await readJson(
      c.req.raw,
      addProjectRequestSchema,
      REQUEST_BODY_MAX_BYTES
    );

    if (!path.isAbsolute(body.path)) {
      throw new NakamaApiError("Pick a folder on this computer.", 400);
    }

    let folder: string;

    try {
      folder = await realpath(body.path);

      if (!(await stat(folder)).isDirectory()) {
        throw new NakamaApiError("Pick a folder, not a file.", 400);
      }
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        throw new NakamaApiError("That folder does not exist.", 404);
      }

      throw error;
    }

    const project = { name: path.basename(folder), path: folder };

    await addStoredProject(project);

    return json<CodeProjectResponse>({ project: await toCodeProject(project) });
  });

  // Makes a new empty git folder in ~/code for a session that starts from
  // scratch, and adds it as a project. Only the desktop app serves it.
  app.post("/v1/code/projects/scratch", async (c) => {
    requireOrgAdminFromContext(c);

    if (process.env.NAKAMA_DESKTOP !== "1") {
      throw new NakamaApiError("Not found", 404);
    }

    const projectsDir = path.join(homeDir(), PROJECTS_DIR_NAME);

    await mkdir(projectsDir, { recursive: true });

    const project = await claimScratchFolder(projectsDir);

    // The folder is ours and still empty, so a failure removes it.
    try {
      await gitInit(project.path);
      await addStoredProject(project);
    } catch (error) {
      await rm(project.path, { force: true, recursive: true });
      throw error;
    }

    return json<CodeProjectResponse>(
      { project: await toCodeProject(project) },
      201
    );
  });
}
