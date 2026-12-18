import { readFileSync } from "node:fs";
import { totalmem } from "node:os";

const MIB = 1024 * 1024;

// A container's limit can sit below the machine's RAM: cgroup v2, then v1.
const CGROUP_LIMIT_FILES = [
  "/sys/fs/cgroup/memory.max",
  "/sys/fs/cgroup/memory/memory.limit_in_bytes",
];

/** Memory this process can use, in MiB: the machine's RAM or its container limit. */
export function readMachineMemoryMib(): number {
  // For a machine whose size the checks below misread.
  const configured = Number(process.env.NAKAMA_MACHINE_MEMORY_MIB);

  if (Number.isSafeInteger(configured) && configured > 0) {
    return configured;
  }

  let bytes = totalmem();

  for (const path of CGROUP_LIMIT_FILES) {
    try {
      const limit = Number(readFileSync(path, "utf8").trim());

      // "max", or v1's near-2^63 "no limit", leaves the machine's RAM.
      if (Number.isFinite(limit) && limit > 0 && limit < bytes) {
        bytes = limit;
      }
    } catch {
      /* Not in a container, or this cgroup version is not mounted. */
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
