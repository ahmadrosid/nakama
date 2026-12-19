import { readFileSync } from "node:fs";
import { totalmem } from "node:os";
import { join } from "node:path";

const MIB = 1024 * 1024;

// A container's or service's limit can sit below the machine's RAM.
const CGROUP_ROOT = "/sys/fs/cgroup";

/**
 * The limit files to read: those of this process's own cgroup and of each
 * parent, under cgroup v2, then v1. systemd's MemoryMax= sets the limit on
 * the service's cgroup, not on the root.
 */
function cgroupLimitFiles() {
  let lines: string[] = [];

  try {
    lines = readFileSync("/proc/self/cgroup", "utf8").split("\n");
  } catch {
    /* Not on Linux. */
  }

  const files = new Set<string>();

  const addWithParents = (mount: string, path: string, file: string) => {
    const parts = path.split("/").filter(Boolean);

    for (let depth = parts.length; depth >= 0; depth--) {
      files.add(join(mount, ...parts.slice(0, depth), file));
    }
  };

  for (const line of lines) {
    // "hierarchy-id:controllers:path"; the path itself can hold ":".
    const [, controllers, ...rest] = line.split(":");
    const path = rest.join(":");

    if (controllers === "" && path) {
      addWithParents(CGROUP_ROOT, path, "memory.max");
    } else if (controllers?.split(",").includes("memory") && path) {
      addWithParents(
        join(CGROUP_ROOT, "memory"),
        path,
        "memory.limit_in_bytes"
      );
    }
  }

  // In a container with its own cgroup namespace the root holds the limit.
  files.add(join(CGROUP_ROOT, "memory.max"));
  files.add(join(CGROUP_ROOT, "memory", "memory.limit_in_bytes"));

  return files;
}

/** Memory this process can use, in MiB: the machine's RAM or its cgroup limit. */
export function readMachineMemoryMib(): number {
  // For a machine whose size the checks below misread.
  const configured = Number(process.env.NAKAMA_MACHINE_MEMORY_MIB);

  if (Number.isSafeInteger(configured) && configured > 0) {
    return configured;
  }

  let bytes = totalmem();

  for (const path of cgroupLimitFiles()) {
    try {
      const limit = Number(readFileSync(path, "utf8").trim());

      // "max", or v1's near-2^63 "no limit", leaves the machine's RAM.
      if (Number.isFinite(limit) && limit > 0 && limit < bytes) {
        bytes = limit;
      }
    } catch {
      /* This cgroup is not mounted here, or this version is not in use. */
    }
  }

  return Math.floor(bytes / MIB);
}

/** "2 GB", "1 GB", "3.8 GB": MiB as people name machine sizes. */
export function formatMemoryGb(mib: number) {
  return `${Math.round((mib / 1024) * 10) / 10} GB`;
}

/**
 * Whether the machine meets a requirement stated as a nominal size. The
 * kernel keeps part of the RAM for itself, so a 2 GB machine reports a little
 * under 2048 MiB; a tenth of slack keeps it in while a 1 GB one stays out.
 */
export function meetsMemoryRequirement(
  availableMib: number,
  requiredMib: number
) {
  return availableMib >= requiredMib * 0.9;
}
