import { jsonSchemaFromZod, type ToolDefinition } from "@nakama/core";
import { z } from "zod";

const inputSchema = z.object({
  action: z.enum(["list", "output", "stop"]),
  id: z.string().describe("Job ID. Required for output and stop.").optional(),
});

/** Watches and stops what `bash` started with `background`. */
export const jobTool: ToolDefinition = {
  description:
    "Manage the background jobs this chat started with bash background=true. list shows them, output returns the output since your last read, stop ends one. You get a message when a job ends by itself, so do not poll for that.",
  name: "job",
  parameters: jsonSchemaFromZod(inputSchema),
  async run(input, context) {
    const { action, id } = inputSchema.parse(input);
    const jobs = context.backgroundJobs;

    if (!jobs) {
      throw new Error("Background jobs are not available in this chat.");
    }

    if (action === "list") {
      return { jobs: jobs.list() };
    }

    if (!id) {
      throw new Error("id is required.");
    }

    return action === "stop" ? jobs.stop(id) : jobs.output(id);
  },
};
