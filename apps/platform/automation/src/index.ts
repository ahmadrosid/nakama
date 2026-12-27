import { runWorker } from "@nakama/core/run-worker";

await runWorker("worker:automation", () => import("./worker"));
