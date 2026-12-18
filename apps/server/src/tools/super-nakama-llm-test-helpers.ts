import {
  type ChatMessage,
  loadUserConfig,
  type ProviderInstance,
  readBundledSkillBody,
  type ToolCall,
  type ToolContext,
  type ToolDefinition,
  toLlmToolDefinition,
} from "@nakama/core";
import {
  SUPER_NAKAMA_SYSTEM_PROMPT,
  SUPER_NAKAMA_TOOL_AUTHORING_RULES,
} from "@nakama/db";
import { createProviderForInstance } from "../providers/create";
import { cassetteFilePath, loadCassette } from "../testing/llm-msw-cassette";

type SkillName = Parameters<typeof readBundledSkillBody>[0];

async function resolveDeepseekInstance(): Promise<ProviderInstance | null> {
  const config = await loadUserConfig();

  const configured =
    config?.providers.find(
      (provider) => provider.type === "deepseek" && provider.apiKey.trim()
    ) ?? null;

  if (configured) {
    return configured;
  }

  const apiKey = process.env.DEEPSEEK_API_KEY?.trim();

  if (!apiKey) {
    return null;
  }

  return {
    apiKey,
    createdAt: new Date().toISOString(),
    id: "env-deepseek",
    label: "DeepSeek",
    type: "deepseek",
  };
}

/**
 * The DeepSeek provider to record `cassetteName` with, or null to replay it.
 * Throws when there is no cassette and no key to record one.
 */
export async function resolveDeepseekRecording(
  cassetteName: string
): Promise<ProviderInstance | null> {
  const cassettePath = cassetteFilePath(cassetteName);
  const existing = await loadCassette(cassettePath);
  const mode = process.env.LLM_VCR_MODE?.trim().toLowerCase();
  const instance = await resolveDeepseekInstance();

  if (!existing && mode !== "record" && !instance) {
    throw new Error(
      `Missing DeepSeek credentials to record ${cassetteName} cassette. Set DEEPSEEK_API_KEY or configure a DeepSeek provider, then run with LLM_VCR_MODE=record.`
    );
  }

  return instance;
}

async function buildSuperNakamaSystemPrompt(
  skillName: SkillName
): Promise<string> {
  const skillBody = await readBundledSkillBody(skillName);

  return [
    SUPER_NAKAMA_SYSTEM_PROMPT.trim(),
    "",
    SUPER_NAKAMA_TOOL_AUTHORING_RULES.trim(),
    "",
    `# Active Skill: ${skillName}`,
    skillBody.trim(),
  ].join("\n");
}

/**
 * Runs Super Nakama with one skill active until the model calls `toolName`.
 * Other tool calls run, and a reply without tool calls gets one "yes", since
 * the skill confirms in chat first. Returns the call, or null.
 */
export async function chatUntilToolCall(options: {
  instance: ProviderInstance | null;
  maxTurns: number;
  modelId: string;
  skillName: SkillName;
  toolContext: ToolContext;
  toolName: string;
  tools: ToolDefinition[];
  userAsk: string;
}): Promise<ToolCall | null> {
  const { maxTurns, toolContext, toolName, tools } = options;
  const toolDefs = tools.map(toLlmToolDefinition);

  const liveProvider = createProviderForInstance(
    options.instance ?? {
      apiKey: "sk-replay-placeholder",
      createdAt: new Date().toISOString(),
      id: "replay-deepseek",
      label: "DeepSeek",
      type: "deepseek",
    },
    options.modelId
  );

  if (!liveProvider) {
    throw new Error("Failed to construct DeepSeek provider.");
  }

  const system = await buildSuperNakamaSystemPrompt(options.skillName);
  const messages: ChatMessage[] = [{ content: options.userAsk, role: "user" }];
  let createCall: ToolCall | null = null;
  let confirmed = false;

  for (let turn = 0; turn < maxTurns; turn += 1) {
    const result = await liveProvider.generateChat({
      messages,
      system,
      tools: toolDefs,
    });

    messages.push(result.assistantMessage);

    const found = result.toolCalls?.find((call) => call.name === toolName);

    if (found) {
      createCall = found;
      break;
    }

    if (result.toolCalls?.length) {
      for (const call of result.toolCalls) {
        const tool = tools.find((entry) => entry.name === call.name);

        const output = tool
          ? await tool.run(call.arguments, toolContext)
          : { error: `Unknown tool: ${call.name}` };

        messages.push({
          content: JSON.stringify(output),
          name: call.name,
          role: "tool",
          toolCallId: call.id,
        });
      }

      continue;
    }

    // The skill confirms in chat before it calls the tool.
    if (!confirmed) {
      confirmed = true;
      messages.push({ content: "yes", role: "user" });
      continue;
    }

    break;
  }

  return createCall;
}
