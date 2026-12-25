import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { devices, simctl } from "./code-simulator-tools.mjs";

// H.264 bytes not yet pulled by the panel. Past this the panel is behind:
// drop them and let it wait for the next key frame.
const MAX_VIDEO_BACKLOG = 4 * 1024 * 1024;

const INPUT_TIMEOUT_MS = 8000;

const MAX_REPLY_CHARS = 4096;

function stopChild(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const timer = setTimeout(() => child.kill("SIGKILL"), 350);
    child.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill("SIGTERM");
  });
}

export async function disposeDevice(current) {
  await Promise.all([stopChild(current.capture), stopChild(current.companion)]);

  if (current.directory) {
    try {
      await rm(current.directory, { force: true, recursive: true });
    } catch (error) {
      console.error("Cannot remove the simulator socket directory", error.code);
    }
  }
}

export function clearVideo(video) {
  video.chunks = [];
  video.size = 0;
  video.reset = true;
}

/**
 * Boots a simulator and connects the companion and the helper. `current.lost`
 * runs when they stop. `watched` says whether a panel plays the video.
 */
export async function openDevice(current, { companion, helper, watched }) {
  const { id } = current;
  const { signal } = current.abort;

  if (signal.aborted) {
    return false;
  }

  current.info = (await devices(signal)).find((item) => item.id === id);

  if (!current.info) {
    return false;
  }

  await simctl(["bootstatus", id, "-b"], { signal, timeout: 120_000 });

  if (signal.aborted) {
    return false;
  }

  const directory = await mkdtemp("/tmp/nakama-sim-");

  if (signal.aborted) {
    await rm(directory, { recursive: true, force: true });

    return false;
  }

  current.directory = directory;
  const socket = join(directory, "device.sock");

  const native = spawn(
    companion,
    [
      "--udid",
      id,
      "--grpc-domain-sock",
      socket,
      "--idle-shutdown-time",
      "15",
      "--terminate-offline",
      "YES",
    ],
    {
      stdio: ["ignore", "pipe", "ignore"],
    }
  );

  current.companion = native;

  const ready = await new Promise((resolve) => {
    const timer = setTimeout(() => finish(false), 15_000);
    const onError = () => finish(false);
    let output = "";

    const onData = (chunk) => {
      output += chunk;

      if (output.length > 4096) {
        finish(false);
      }

      if (output.includes("\n")) {
        finish(output.includes("grpc_path"));
      }
    };

    function finish(value) {
      clearTimeout(timer);
      native.stdout.off("data", onData);
      native.off("close", onError);
      signal.removeEventListener("abort", onError);
      resolve(value);
    }

    native.once("error", onError);
    native.once("close", onError);
    signal.addEventListener("abort", onError, { once: true });
    native.stdout.on("data", onData);
  });

  if (!ready || signal.aborted) {
    return false;
  }

  const capture = spawn(helper, ["combined", socket, id], {
    stdio: ["pipe", "pipe", "ignore", "pipe"],
  });

  current.capture = capture;

  const onClose = () => {
    if (!signal.aborted) {
      current.lost();
    }
  };

  native.once("close", onClose);
  capture.once("close", onClose);
  capture.once("error", onClose);
  capture.stdin.on("error", onClose);

  const sized = new Promise((resolve) => {
    signal.addEventListener("abort", () => resolve(false), { once: true });
    const replies = createInterface({ input: capture.stdout });
    replies.on("line", (line) => {
      if (line.length > (current.replyLimit ?? MAX_REPLY_CHARS)) {
        onClose();

        return;
      }

      try {
        const reply = JSON.parse(line);

        if (reply.width && reply.height) {
          current.dimensions = reply;
          resolve(true);
        } else {
          current.reply?.(reply);
        }
      } catch {
        onClose();
      }
    });
  });

  // The H.264 stream, in order. `reset` tells the panel to drop what it
  // has and wait for a key frame.
  const video = { chunks: [], reset: true, size: 0 };
  current.video = video;
  capture.stdio[3].on("data", (chunk) => {
    if (signal.aborted) {
      return;
    }

    video.at = Date.now();

    if (!watched()) {
      return;
    }

    if (video.size + chunk.length > MAX_VIDEO_BACKLOG) {
      clearVideo(video);
    }

    video.chunks.push(chunk);
    video.size += chunk.length;
  });

  // The helper describes the screen first, and gives up after 15 s.
  return sized;
}

/** Sends the helper one command at a time; it answers in order. */
export function command(
  current,
  line,
  { limit, timeout = INPUT_TIMEOUT_MS } = {}
) {
  const run = async () => {
    if (current.abort.signal.aborted || !current.capture) {
      return { ok: false };
    }

    return new Promise((resolve) => {
      const timer = setTimeout(() => current.lost(), timeout);

      current.replyLimit = limit;
      current.reply = (reply) => {
        clearTimeout(timer);
        current.reply = undefined;
        current.replyLimit = undefined;
        resolve(reply);
      };

      current.capture.stdin.write(JSON.stringify(line) + "\n");
    });
  };

  const result = (current.queue ?? Promise.resolve()).then(run);
  current.queue = result;

  return result;
}
