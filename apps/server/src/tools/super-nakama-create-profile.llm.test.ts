/**
 * Live LLM cassette test: Super Nakama create-profile end-to-end.
 *
 * Starts from a one-line user ask (real Super Nakama confirm-first flow), then
 * continues briefly until `create_profile` is called. Asserts defaults after
 * executing the tool.
 *
 * Record (needs DeepSeek key in ~/.nakama config, or DEEPSEEK_API_KEY):
 *   LLM_VCR_MODE=record bun test src/tools/super-nakama-create-profile.llm.test.ts
 *
 * Replay (default when cassette exists; CI-safe):
 *   bun test src/tools/super-nakama-create-profile.llm.test.ts
 */

import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_BUNDLED_SKILL_NAMES } from "@nakama/core";
import {
  createInMemoryDatabaseAdapter,
  ensureBuiltinToolDefinitions,
} from "@nakama/db";
import { z } from "zod";
import { ProfileService } from "../services/profile-service";
import { SuperNakamaSessionState } from "../services/super-nakama-session-state";
import { withMswCassette } from "../testing/llm-msw-cassette";
import {
  chatUntilToolCall,
  resolveDeepseekRecording,
} from "./super-nakama-llm-test-helpers";
import { createSuperNakamaTools } from "./super-nakama-tools";

const cassetteName = "super-nakama-create-profile";

const modelId = "deepseek-v4-flash";

const deepseekChatCompletionsUrl = "https://api.deepseek.com/chat/completions";

const ORG_ID = "org_super_nakama_llm";

const SESSION_ID = "session_super_nakama_llm";

const USER_ASK = "Create a Refund Support Bot for customer refund questions.";

const MAX_TURNS = 5;

const CreateProfileArgumentsSchema = z
  .object({
    isSuper: z.boolean().optional(),
    name: z.string(),
    soulFiles: z.record(z.string(), z.string()),
  })
  .passthrough();

const CreatedProfileSchema = z.object({
  profile: z.object({
    id: z.string(),
    isSuper: z.boolean(),
    name: z.string(),
    skills: z.array(z.object({ name: z.string() })),
    systemPrompt: z.string(),
    tools: z.array(z.object({ name: z.string() })),
  }),
});

const DEFAULT_TOOL_NAMES = [
  "read_file",
  "write_file",
  "edit_file",
  "search_files",
  "knowledge_base_search",
  "web_fetch",
] as const;

let tempConfigDir: string | null = null;

let previousConfigDir: string | undefined;

afterEach(async () => {
  if (previousConfigDir === undefined) {
    delete process.env.NAKAMA_CONFIG_DIR;
  } else {
    process.env.NAKAMA_CONFIG_DIR = previousConfigDir;
  }

  if (tempConfigDir) {
    await rm(tempConfigDir, { force: true, recursive: true });
    tempConfigDir = null;
  }
});

async function seedDefaultBundledSkills(
  db: ReturnType<typeof createInMemoryDatabaseAdapter>,
  root: string
): Promise<void> {
  const now = new Date().toISOString();

  for (const name of DEFAULT_BUNDLED_SKILL_NAMES) {
    await db.upsertSkill({
      createdAt: now,
      createdBy: "bundled",
      description: `Bundled skill ${name}`,
      disableModelInvocation: false,
      enabled: true,
      hasTool: false,
      id: `skill_${name.replaceAll("-", "_")}`,
      name,
      sourcePath: join(root, "skills", name),
      updatedAt: now,
    });
  }
}

test(
  "Super Nakama prompt + create-profile skill creates a profile with defaults",
  async () => {
    const instance = await resolveDeepseekRecording(cassetteName);

    previousConfigDir = process.env.NAKAMA_CONFIG_DIR;
    tempConfigDir = await mkdtemp(
      join(tmpdir(), "nakama-super-nakama-create-profile-")
    );
    process.env.NAKAMA_CONFIG_DIR = tempConfigDir;

    const db = createInMemoryDatabaseAdapter();
    await ensureBuiltinToolDefinitions(db);
    await seedDefaultBundledSkills(db, tempConfigDir);

    const profileService = new ProfileService(db);
    const sessionState = new SuperNakamaSessionState();
    sessionState.beginTurn(SESSION_ID);
    sessionState.beginTurn(SESSION_ID);
    const tools = createSuperNakamaTools(profileService, sessionState);
    const toolContext = { orgId: ORG_ID, sessionId: SESSION_ID };

    const createProfileTool = tools.find(
      (entry) => entry.name === "create_profile"
    );

    if (!createProfileTool) {
      throw new Error("create_profile tool missing");
    }

    await withMswCassette(
      cassetteName,
      async () => {
        const createCall = await chatUntilToolCall({
          instance,
          maxTurns: MAX_TURNS,
          modelId,
          skillName: "create-profile",
          toolContext,
          toolName: "create_profile",
          tools,
          userAsk: USER_ASK,
        });

        expect(createCall?.name).toBe("create_profile");

        const args = CreateProfileArgumentsSchema.parse(
          createCall?.arguments ?? {}
        );

        expect(args.name.toLowerCase()).toContain("refund");
        expect(args.isSuper).not.toBe(true);

        const soul = args.soulFiles;
        expect(soul["SOUL.md"].trim().length).toBeGreaterThan(0);
        expect(soul["STYLE.md"].trim().length).toBeGreaterThan(0);
        expect(soul["INSTRUCTIONS.md"].trim().length).toBeGreaterThan(0);

        if ("MEMORY.md" in soul) {
          expect(String(soul["MEMORY.md"] ?? "").trim()).toBe("");
        }

        const created = CreatedProfileSchema.parse(
          await createProfileTool.run(args, toolContext)
        );

        expect(created.profile.name.toLowerCase()).toContain("refund");
        expect(created.profile.isSuper).toBe(false);
        expect(created.profile.systemPrompt.trim().length).toBeGreaterThan(0);

        const assignedToolNames = created.profile.tools.map(
          (tool) => tool.name
        );

        for (const toolName of DEFAULT_TOOL_NAMES) {
          expect(assignedToolNames).toContain(toolName);
        }

        const assignedSkillNames = created.profile.skills.map(
          (skill) => skill.name
        );

        for (const skillName of DEFAULT_BUNDLED_SKILL_NAMES) {
          expect(assignedSkillNames).toContain(skillName);
        }

        const soulDir = join(
          tempConfigDir!,
          "orgs",
          ORG_ID,
          "profiles",
          created.profile.id
        );

        const soulMd = await readFile(join(soulDir, "SOUL.md"), "utf8");
        const styleMd = await readFile(join(soulDir, "STYLE.md"), "utf8");

        const instructionsMd = await readFile(
          join(soulDir, "INSTRUCTIONS.md"),
          "utf8"
        );

        const memoryMd = await readFile(join(soulDir, "MEMORY.md"), "utf8");

        expect(soulMd.trim().length).toBeGreaterThan(0);
        expect(styleMd.trim().length).toBeGreaterThan(0);
        expect(instructionsMd.trim().length).toBeGreaterThan(0);
        expect(memoryMd).toBe("");
        expect(soulMd).toBe(String(soul["SOUL.md"]));
        expect(styleMd).toBe(String(soul["STYLE.md"]));
        expect(instructionsMd).toBe(String(soul["INSTRUCTIONS.md"]));
      },
      { url: deepseekChatCompletionsUrl }
    );
  },
  { timeout: 180_000 }
);
