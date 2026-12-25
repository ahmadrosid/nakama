/**
 * Live LLM cassette test: Super Nakama create-automation end-to-end.
 *
 * Starts from a one-line user ask (confirm-schedule skill flow), then
 * continues briefly until `create_automation` is called. Asserts the saved
 * automation after executing the tool.
 *
 * Record (needs DeepSeek key in ~/.nakama config, or DEEPSEEK_API_KEY):
 *   LLM_VCR_MODE=record bun test src/tools/super-nakama-create-automation.llm.test.ts
 *
 * Replay (default when cassette exists; CI-safe):
 *   bun test src/tools/super-nakama-create-automation.llm.test.ts
 */
import { expect, test } from "bun:test";
import {
  createInMemoryDatabaseAdapter,
  SUPER_NAKAMA_PROFILE_ID,
  SUPER_NAKAMA_SYSTEM_PROMPT,
} from "@nakama/db";
import { z } from "zod";
import { AutomationRunner } from "../services/automation-runner";
import { AutomationService } from "../services/automation-service";
import { withMswCassette } from "../testing/llm-msw-cassette";
import { createAutomationTools } from "./automation-tools";
import {
  chatUntilToolCall,
  resolveDeepseekRecording,
} from "./super-nakama-llm-test-helpers";

const cassetteName = "super-nakama-create-automation";

const AutomationTriggerResultSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("manual") }),
  z.object({
    cron: z.string(),
    timezone: z.string().optional(),
    type: z.literal("schedule"),
  }),
  z.object({
    at: z.string(),
    timezone: z.string().optional(),
    type: z.literal("runAt"),
  }),
]);

const CreateAutomationCallSchema = z.object({
  delivery: z.unknown().optional(),
  description: z.string().min(1),
  name: z.string().min(1),
  prompt: z.string().min(1),
  trigger: AutomationTriggerResultSchema,
});

const CreatedAutomationSchema = z.object({
  delivery: z.unknown(),
  description: z.string(),
  enabled: z.boolean(),
  id: z.string(),
  name: z.string(),
  nextRunAt: z.string().nullable(),
  prompt: z.string(),
  trigger: AutomationTriggerResultSchema,
});

const modelId = "deepseek-v4-flash";

const deepseekChatCompletionsUrl = "https://api.deepseek.com/chat/completions";

const ORG_ID = "org_super_nakama_automation_llm";

const SESSION_ID = "session_super_nakama_automation_llm";

const USER_TIMEZONE = "Asia/Jakarta";

const USER_ASK =
  "Remind me every Monday at 9am Asia/Jakarta to review open tasks. Just save the results — no delivery.";

const MAX_TURNS = 5;

async function seedOrgAndSuperNakama(
  db: ReturnType<typeof createInMemoryDatabaseAdapter>
): Promise<void> {
  const now = new Date().toISOString();

  await db.upsertOrganization({
    createdAt: now,
    id: ORG_ID,
    name: "Super Nakama Automation Org",
    slug: "super-nakama-automation-org",
    updatedAt: now,
  });

  await db.upsertProfile({
    createdAt: now,
    id: SUPER_NAKAMA_PROFILE_ID,
    isDefault: false,
    isSuper: true,
    model: null,
    name: "Super Nakama",
    orgId: ORG_ID,
    systemPrompt: SUPER_NAKAMA_SYSTEM_PROMPT,
    updatedAt: now,
  });
}

test(
  "Super Nakama prompt + create-automation skill creates a Monday schedule",
  async () => {
    const instance = await resolveDeepseekRecording(cassetteName);

    const db = createInMemoryDatabaseAdapter();
    await seedOrgAndSuperNakama(db);

    const automationService = new AutomationService(db, {
      getUserTimezone: async () => USER_TIMEZONE,
    });

    // SAFETY: This test only runs create_automation; its runner never invokes the agent.
    const automationRunner = new AutomationRunner(automationService, {
      runAutomationPrompt: async () => "ok",
    } as never);

    const tools = createAutomationTools(automationService, automationRunner);

    const toolContext = {
      orgId: ORG_ID,
      orgRole: "admin" as const,
      profileId: SUPER_NAKAMA_PROFILE_ID,
      sessionId: SESSION_ID,
    };

    const createAutomationTool = tools.find(
      (entry) => entry.name === "create_automation"
    );

    if (!createAutomationTool) {
      throw new Error("create_automation tool missing");
    }

    await withMswCassette(
      cassetteName,
      async () => {
        const createCall = await chatUntilToolCall({
          instance,
          maxTurns: MAX_TURNS,
          modelId,
          skillName: "create-automation",
          toolContext,
          toolName: "create_automation",
          tools,
          userAsk: USER_ASK,
        });

        expect(createCall?.name).toBe("create_automation");

        const parsedArgs = CreateAutomationCallSchema.safeParse(
          createCall?.arguments
        );

        if (!parsedArgs.success) {
          throw new Error(
            "Model returned invalid create_automation arguments."
          );
        }

        const args = parsedArgs.data;
        const trigger = args.trigger;
        expect(args.prompt.toLowerCase()).toMatch(/task|review/);
        expect(trigger.type).toBe("schedule");

        if (trigger.type === "schedule") {
          expect(trigger.cron).toMatch(/\b9\b|\b09\b/);
          expect(trigger.cron).toMatch(/\b1\b/);
          expect(trigger.timezone).toBe(USER_TIMEZONE);
        }

        expect(args.delivery).toBeUndefined();

        const created = CreatedAutomationSchema.parse(
          await createAutomationTool.run(args, toolContext)
        );

        expect(created.id.startsWith("automation")).toBe(true);
        expect(created.name.trim().length).toBeGreaterThan(0);
        expect(created.prompt.toLowerCase()).toMatch(/task|review/);
        expect(created.trigger.type).toBe("schedule");

        if (created.trigger.type === "schedule") {
          expect(created.trigger.timezone ?? USER_TIMEZONE).toBe(USER_TIMEZONE);
        }

        expect(created.delivery).toBeNull();
        expect(created.enabled).toBe(true);
        expect(created.nextRunAt).not.toBeNull();

        const listed = await automationService.listForOrg(ORG_ID, {
          orgRole: "admin",
        });

        expect(listed.automations).toHaveLength(1);
        expect(listed.automations[0]?.id).toBe(created.id);
        expect(listed.automations[0]?.profileId).toBe(SUPER_NAKAMA_PROFILE_ID);
      },
      { url: deepseekChatCompletionsUrl }
    );
  },
  { timeout: 180_000 }
);
