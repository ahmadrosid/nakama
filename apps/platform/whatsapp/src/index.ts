import { runWorker } from "@nakama/core/run-worker";

await runWorker("worker:whatsapp", () => import("./worker"));
