import { runWorker } from "@nakama/core/run-worker";

await runWorker("worker:discord", () => import("./worker"));
