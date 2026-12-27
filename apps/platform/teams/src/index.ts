import { runWorker } from "@nakama/core/run-worker";

await runWorker("worker:teams", () => import("./worker"));
