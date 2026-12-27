import { runWorker } from "@nakama/core/run-worker";

await runWorker("worker:telegram", () => import("./worker"));
