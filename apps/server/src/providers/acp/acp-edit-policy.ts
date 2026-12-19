import { lstatSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, resolve, sep } from "node:path";
import type * as acp from "@agentclientprotocol/sdk";

export function isCanonicalFolder(folder: string): boolean {
  try {
    return realpathSync(folder) === folder && statSync(folder).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The device and inode of the folder at this path, so a folder renamed into
 * its place is told apart from it. Null when no folder is there.
 */
export function folderId(folder: string): string | null {
  try {
    const entry = lstatSync(folder, { bigint: true });

    return entry.isDirectory() ? `${entry.dev}:${entry.ino}` : null;
  } catch {
    return null;
  }
}

/**
 * Approves an agent's file edit only when every file it touches is inside the
 * profile folder. Commands are never approved here: a shell command's paths
 * cannot be checked, so they stay denied.
 */
export function isEditInsideFolder(
  folder: string,
  toolCall: acp.ToolCallUpdate
): boolean {
  if (toolCall.kind !== "edit") {
    return false;
  }

  const locations = toolCall.locations ?? [];

  if (locations.length === 0 || !isCanonicalFolder(folder)) {
    return false;
  }

  return locations.every(({ path }) => {
    // The system follows a link before it applies "..", so a path with
    // "." or ".." cannot be checked by its text.
    if (!isAbsolute(path) || path.split(/[\\/]/).some(isDotSegment)) {
      return false;
    }

    const target = realpath(path);

    return (
      target !== null &&
      target.startsWith(folder + sep) &&
      !hasOtherNames(target)
    );
  });
}

/**
 * A file with more than one hard link: an edit through this name changes the
 * file under its other names too, which can be outside the folder.
 */
function hasOtherNames(path: string): boolean {
  try {
    const entry = lstatSync(path);

    return entry.isFile() && entry.nlink > 1;
  } catch (error) {
    // A new file has no other name. Any other error fails closed.
    return !(
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT"
    );
  }
}

function isDotSegment(segment: string): boolean {
  return segment === "." || segment === "..";
}

/**
 * Resolves symlinks for the nearest existing ancestor, so a new file inside the
 * folder is checked against its real location. Null when an entry on the path
 * exists but does not resolve, such as a link that points nowhere: a write
 * through it lands where the link points.
 */
function realpath(path: string): string | null {
  let current = resolve(path);
  const rest: string[] = [];

  while (true) {
    try {
      const resolved = realpathSync(current);

      return rest.length > 0 ? resolve(resolved, ...rest.reverse()) : resolved;
    } catch {
      if (entryExists(current)) {
        return null;
      }

      const parent = dirname(current);

      if (parent === current) {
        return null;
      }

      rest.push(basename(current));
      current = parent;
    }
  }
}

function entryExists(path: string): boolean {
  try {
    lstatSync(path);

    return true;
  } catch (error) {
    return !(
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT"
    );
  }
}
