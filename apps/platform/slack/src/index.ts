import { runWorker } from "@nakama/core/run-worker";

await runWorker("worker:slack", () => import("./worker"));
