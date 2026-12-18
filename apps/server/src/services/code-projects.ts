import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { getUserConfigDir, NakamaApiError, writeTextFile } from "@nakama/core";
import { z } from "zod";
import { folderId } from "../providers/acp/acp-edit-policy";

const CODE_PROJECTS_FILE = "code-projects.json";

const MAX_CODE_PROJECTS = 200;

const CODE_PROJECTS_MAX_BYTES = 256 * 1024;

const storedProjectsSchema = z.object({
  projects: z
    .array(
      z.object({
        id: z.string().optional(),
        name: z.string(),
        path: z.string(),
      })
    )
    .max(MAX_CODE_PROJECTS),
});

export type StoredProject = z.infer<
  typeof storedProjectsSchema
>["projects"][number];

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

// Older clones can have a linked home directory. The folder itself must still match.
export async function isSavedCodeRoot(root: string): Promise<boolean> {
  const id = root ? folderId(root) : null;

  if (!id) {
    return false;
  }

  const saved = (await readStoredProjects()).find(
    (project) => project.path === root
  );

  // A project saved before folder ids keeps the folder found there first.
  if (saved && !saved.id) {
    let accepted = false;
    await updateStoredProjects((projects) => {
      const current = projects.find((project) => project.path === root);

      if (!current || (current.id && current.id !== id)) {
        return null;
      }

      accepted = true;

      return current.id
        ? null
        : projects.map((project) =>
            project === current ? { ...current, id } : project
          );
    });

    return accepted;
  }

  return saved?.id === id;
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
    const id = folderId(project.path);

    if (!id) {
      throw new NakamaApiError("That folder does not exist.", 404);
    }

    const saved = projects.find((stored) => stored.path === project.path);

    // Adding a saved path again trusts the folder now there.
    if (saved) {
      return saved.id === id
        ? null
        : projects.map((stored) =>
            stored === saved ? { ...saved, id } : stored
          );
    }

    if (projects.length >= MAX_CODE_PROJECTS) {
      throw new NakamaApiError(
        `Code mode holds at most ${MAX_CODE_PROJECTS} projects.`,
        409
      );
    }

    return [...projects, { ...project, id }];
  });
}

export function removeStoredProject(folder: string) {
  return updateStoredProjects((projects) => {
    const next = projects.filter((stored) => stored.path !== folder);

    if (next.length === projects.length) {
      throw new NakamaApiError("That project is not in the list.", 404);
    }

    return next;
  });
}
