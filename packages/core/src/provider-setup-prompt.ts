import { resolveCloudflareAccountInput } from "./cloudflare-provider-config";
import {
  isValidBaseUrl,
  normalizeBaseUrl,
  parseWireApi,
  validateCustomModels,
  validateDisplayName,
} from "./compatible-provider-config";
import type { CustomModelEntry, ProviderModelOption } from "./contract";
import {
  isDiscoveryModelProvider,
  NETRA_AGENT_MODEL_ID,
} from "./discovery-providers";
import {
  defaultOllamaBaseUrl,
  defaultOllamaLabel,
  type OllamaHostMode,
  ollamaRequiresApiKey,
} from "./ollama-provider-config";
import {
  createProviderInstanceId,
  defaultProviderLabel,
  type ProviderInstance,
  type UserConfig,
  type UserProviderName,
} from "./user-config";

export type DiscoveredSetupModel = ProviderModelOption & {
  cachedInputPerMillionUsd?: number;
  recommendedApi?: CustomModelEntry["recommendedApi"];
};

export interface ProviderSetupPromptOptions {
  discoverModels?: (
    provider: UserProviderName,
    apiKey: string
  ) => Promise<DiscoveredSetupModel[]>;
  getDefaultModel: (provider: UserProviderName) => string;
  getModelById: (modelId: string) => ProviderModelOption | undefined;
  getModelsForProvider: (provider: UserProviderName) => ProviderModelOption[];
  question: (prompt: string) => Promise<string>;
  writeLine: (line: string) => void;
}

const PROVIDER_CHOICES: Array<{ id: UserProviderName; label: string }> = [
  { id: "openai", label: "OpenAI" },
  { id: "anthropic", label: "Anthropic" },
  { id: "openrouter", label: "OpenRouter" },
  { id: "gemini", label: "Gemini" },
  { id: "deepseek", label: "DeepSeek" },
  { id: "netra", label: "Netra Runtime" },
  { id: "doubao", label: "Doubao (Volcengine)" },
  { id: "together", label: "Together AI" },
  { id: "xiaomi", label: "Xiaomi MiMo" },
  { id: "meta", label: "Meta Model API" },
  { id: "vercel_ai_gateway", label: "Vercel AI Gateway" },
  { id: "mistral", label: "Mistral" },
  { id: "qwen", label: "Qwen (DashScope)" },
  { id: "qwen_cn", label: "Qwen (DashScope CN)" },
  { id: "perplexity", label: "Perplexity Sonar" },
  { id: "xai", label: "xAI Grok" },
  { id: "groq", label: "Groq" },
  { id: "cheaper_inference", label: "Cheaper Inference" },
  { id: "standardcompute", label: "Standard Compute" },
  { id: "cerebras", label: "Cerebras" },
  { id: "cloudflare", label: "Cloudflare Worker AI" },
  { id: "fireworks", label: "Fireworks" },
  { id: "ollama", label: "Ollama" },
  { id: "opencode_go", label: "OpenCode Go" },
  { id: "command_code", label: "Command Code" },
  { id: "minimax", label: "MiniMax" },
  { id: "minimax_cn", label: "MiniMax (CN)" },
  { id: "moonshot", label: "Moonshot Kimi" },
  { id: "moonshot_cn", label: "Moonshot Kimi (CN)" },
  { id: "zhipu", label: "GLM (Z.ai)" },
  { id: "zhipu_cn", label: "GLM (CN)" },
  { id: "openai_compatible", label: "Custom (OpenAI-compatible)" },
  { id: "api_route", label: "API Route" },
];

export async function promptForProviderConfig(
  options: ProviderSetupPromptOptions
): Promise<UserConfig> {
  const {
    question,
    writeLine,
    getModelsForProvider,
    getDefaultModel,
    getModelById,
  } = options;

  while (true) {
    writeLine("\nChoose a provider:");

    for (const [index, choice] of PROVIDER_CHOICES.entries()) {
      writeLine(`  ${index + 1}) ${choice.label}`);
    }

    const providerInput = (await question("\nProvider: ")).trim();
    const provider = resolveProviderChoice(providerInput);

    if (!provider) {
      writeLine("Enter a provider number or name.\n");
      continue;
    }

    if (provider === "openai_compatible") {
      const instance = await promptForCompatibleProviderInstance(
        question,
        writeLine
      );

      return buildUserConfigFromInstance(instance);
    }

    if (provider === "ollama") {
      const instance = await promptForOllamaProviderInstance(
        question,
        writeLine
      );

      return buildUserConfigFromInstance(instance);
    }

    const apiKey = (await question("API key: ")).trim();

    if (!apiKey) {
      writeLine("API key is required.\n");
      continue;
    }

    if (provider !== "netra" && isDiscoveryModelProvider(provider)) {
      let models: DiscoveredSetupModel[] = [];

      try {
        models = (await options.discoverModels?.(provider, apiKey)) ?? [];
      } catch {
        writeLine(
          "Model discovery failed. Check the API key. The model ID is not checked.\n"
        );
      }

      if (models.length > 0) {
        writeLine("\nAvailable models:");

        for (const model of models) {
          writeLine(`  ${model.id}`);
        }
      }

      let modelId = "";

      // Ask again here so the provider and API key are kept.
      while (!modelId) {
        const input = (await question("Model ID: ")).trim();

        if (!input) {
          writeLine("Enter a model ID.\n");
        } else if (
          models.length > 0 &&
          !models.some((model) => model.id === input)
        ) {
          writeLine("Enter a model ID from the list.\n");
        } else {
          modelId = input;
        }
      }

      const chosen = models.find((model) => model.id === modelId);
      const customModel: CustomModelEntry = { default: true, id: modelId };

      if (chosen?.contextWindow !== undefined) {
        customModel.contextWindow = chosen.contextWindow;
      }

      if (chosen?.maxOutputTokens !== undefined) {
        customModel.maxOutputTokens = chosen.maxOutputTokens;
      }

      if (chosen?.supportsThinking !== undefined) {
        customModel.supportsThinking = chosen.supportsThinking;
      }

      if (chosen?.supportsVision !== undefined) {
        customModel.supportsVision = chosen.supportsVision;
      }

      if (chosen?.inputPerMillionUsd !== undefined) {
        customModel.inputPerMillionUsd = chosen.inputPerMillionUsd;
      }

      if (chosen?.outputPerMillionUsd !== undefined) {
        customModel.outputPerMillionUsd = chosen.outputPerMillionUsd;
      }

      if (chosen?.cachedInputPerMillionUsd !== undefined) {
        customModel.cachedInputPerMillionUsd = chosen.cachedInputPerMillionUsd;
      }

      if (chosen?.recommendedApi !== undefined) {
        customModel.recommendedApi = chosen.recommendedApi;
      }

      return buildUserConfigFromInstance({
        apiKey,
        createdAt: new Date().toISOString(),
        customModels: [customModel],
        id: createProviderInstanceId(),
        label: defaultProviderLabel(provider, []),
        type: provider,
      });
    }

    if (provider === "netra") {
      let models: ProviderModelOption[] = [];

      try {
        models = (await options.discoverModels?.("netra", apiKey)) ?? [];
      } catch {
        writeLine("Model discovery failed. Enter an exact Netra model ID.\n");
      }

      const chosen = models.find((model) => model.id === NETRA_AGENT_MODEL_ID);

      const modelId =
        chosen?.id ??
        (models.length === 0
          ? (await question("Netra model ID: ")).trim()
          : "");

      if (modelId !== NETRA_AGENT_MODEL_ID) {
        writeLine("Enter an available Netra model ID.\n");
        continue;
      }

      const netraModel: CustomModelEntry = { default: true, id: modelId };

      if (chosen?.supportsThinking !== undefined) {
        netraModel.supportsThinking = chosen.supportsThinking;
      }

      if (chosen?.supportsVision !== undefined) {
        netraModel.supportsVision = chosen.supportsVision;
      }

      return buildUserConfigFromInstance({
        apiKey,
        createdAt: new Date().toISOString(),
        customModels: [netraModel],
        id: createProviderInstanceId(),
        label: "Netra Runtime",
        type: "netra",
      });
    }

    let cloudflareBaseUrl: string | undefined;

    if (provider === "cloudflare") {
      const resolved = resolveCloudflareAccountInput(
        (await question("Account ID: ")).trim()
      );

      if (!resolved) {
        writeLine("Enter a Cloudflare account ID or Workers AI URL.\n");
        continue;
      }

      cloudflareBaseUrl = resolved;
    }

    const models = getModelsForProvider(provider);
    writeLine(`\nSelected provider: ${provider}`);
    writeLine("\nAvailable models:");

    for (const [index, model] of models.entries()) {
      const suffix = model.default ? " (default)" : "";
      writeLine(`  ${index + 1}) ${model.name}${suffix}`);
    }

    const modelInput = (await question("\nModel (optional): ")).trim();

    const selectedModel = resolveModelChoice(modelInput, provider, {
      getDefaultModel,
      getModelsForProvider,
    });

    const catalogModel = getModelById(selectedModel);

    let customModels: CustomModelEntry[] | undefined;

    if ((provider === "fireworks" || provider === "cerebras") && catalogModel) {
      const model: CustomModelEntry = { default: true, id: selectedModel };

      if (catalogModel.supportsThinking !== undefined) {
        model.supportsThinking = catalogModel.supportsThinking;
      }

      if (catalogModel.supportsVision !== undefined) {
        model.supportsVision = catalogModel.supportsVision;
      }

      if (catalogModel.inputPerMillionUsd !== undefined) {
        model.inputPerMillionUsd = catalogModel.inputPerMillionUsd;
      }

      if (catalogModel.outputPerMillionUsd !== undefined) {
        model.outputPerMillionUsd = catalogModel.outputPerMillionUsd;
      }

      customModels = [model];
    } else if (selectedModel !== getDefaultModel(provider)) {
      // The server reads the default from this list. It holds the whole catalog
      // because a saved list replaces the catalog.
      customModels = validateCustomModels(
        models.some((model) => model.id === selectedModel)
          ? models.map((model) => ({
              ...model,
              default: model.id === selectedModel,
            }))
          : [{ default: true, id: selectedModel }]
      );
    }

    const instance: ProviderInstance = {
      apiKey,
      createdAt: new Date().toISOString(),
      id: createProviderInstanceId(),
      label: defaultProviderLabel(provider, []),
      type: provider,
    };

    if (cloudflareBaseUrl) {
      instance.baseUrl = cloudflareBaseUrl;
    }

    if (customModels) {
      instance.customModels = customModels;
    }

    return buildUserConfigFromInstance(instance);
  }
}

function buildUserConfigFromInstance(instance: ProviderInstance): UserConfig {
  return {
    defaultProviderId: instance.id,
    providers: [instance],
  };
}

function resolveProviderChoice(input: string): UserProviderName | null {
  const normalized = input.trim().toLowerCase();

  if (
    normalized === "openai" ||
    normalized === "anthropic" ||
    normalized === "openrouter" ||
    normalized === "gemini" ||
    normalized === "deepseek" ||
    normalized === "netra" ||
    normalized === "doubao" ||
    normalized === "mistral" ||
    normalized === "perplexity" ||
    normalized === "cerebras" ||
    normalized === "cloudflare" ||
    normalized === "fireworks" ||
    normalized === "ollama" ||
    normalized === "openai_compatible" ||
    normalized === "opencode_go" ||
    normalized === "command_code" ||
    normalized === "minimax" ||
    normalized === "minimax_cn" ||
    normalized === "moonshot" ||
    normalized === "moonshot_cn" ||
    normalized === "zhipu" ||
    normalized === "zhipu_cn" ||
    normalized === "xai" ||
    normalized === "groq" ||
    normalized === "cheaper_inference" ||
    normalized === "standardcompute" ||
    normalized === "api_route" ||
    normalized === "together" ||
    normalized === "xiaomi" ||
    normalized === "meta" ||
    normalized === "qwen" ||
    normalized === "qwen_cn" ||
    normalized === "vercel_ai_gateway"
  ) {
    return normalized;
  }

  const numeric = Number(input);

  const choice =
    Number.isInteger(numeric) &&
    numeric >= 1 &&
    numeric <= PROVIDER_CHOICES.length
      ? PROVIDER_CHOICES[numeric - 1]
      : undefined;

  if (choice) {
    return choice.id;
  }

  return null;
}

function resolveModelChoice(
  input: string,
  provider: UserProviderName,
  options: Pick<
    ProviderSetupPromptOptions,
    "getDefaultModel" | "getModelsForProvider"
  >
): string {
  if (!input) {
    return options.getDefaultModel(provider);
  }

  const models = options.getModelsForProvider(provider);

  if (models.some((model) => model.id === input)) {
    return input;
  }

  if (provider === "openrouter" && /^[\w.-]+\/[\w.:-]+$/.test(input)) {
    return input;
  }

  const numeric = Number(input);

  const choice =
    Number.isInteger(numeric) && numeric >= 1 && numeric <= models.length
      ? models[numeric - 1]
      : undefined;

  if (choice) {
    return choice.id;
  }

  return options.getDefaultModel(provider);
}

async function promptForOllamaProviderInstance(
  question: (prompt: string) => Promise<string>,
  writeLine: (line: string) => void
): Promise<ProviderInstance> {
  while (true) {
    writeLine("\nOllama host: 1) Local  2) Cloud");
    const hostInput = (await question("Host [1]: ")).trim().toLowerCase();

    const hostMode: OllamaHostMode =
      hostInput === "2" || hostInput === "cloud" ? "cloud" : "local";

    const defaultBaseUrl = defaultOllamaBaseUrl(hostMode);

    const baseUrl = normalizeBaseUrl(
      (await question(`Base URL (${defaultBaseUrl}): `)).trim() ||
        defaultBaseUrl
    );

    if (!isValidBaseUrl(baseUrl)) {
      writeLine("Enter a valid http(s) base URL.\n");
      continue;
    }

    const apiKey = (
      await question(
        ollamaRequiresApiKey(hostMode) ? "API key: " : "API key (optional): "
      )
    ).trim();

    if (ollamaRequiresApiKey(hostMode) && !apiKey) {
      writeLine("API key is required for Ollama Cloud.\n");
      continue;
    }

    const modelIds = (await question("Model IDs (comma-separated): "))
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);

    if (modelIds.length === 0) {
      writeLine("Enter at least one model id.\n");
      continue;
    }

    return {
      apiKey,
      baseUrl,
      createdAt: new Date().toISOString(),
      customModels: validateCustomModels(
        modelIds.map((id, index) => {
          const model: CustomModelEntry = { id };

          if (index === 0) {
            model.default = true;
          }

          return model;
        })
      ),
      hostMode,
      id: createProviderInstanceId(),
      label: defaultOllamaLabel(hostMode),
      type: "ollama",
    };
  }
}

async function promptForCompatibleProviderInstance(
  question: (prompt: string) => Promise<string>,
  writeLine: (line: string) => void
): Promise<ProviderInstance> {
  while (true) {
    const displayName = validateDisplayName(await question("Provider name: "));
    const baseUrlInput = (await question("Base URL: ")).trim();

    if (!isValidBaseUrl(baseUrlInput)) {
      writeLine("Enter a valid http(s) base URL.\n");
      continue;
    }

    const baseUrl = normalizeBaseUrl(baseUrlInput);
    const apiKey = (await question("API key (optional): ")).trim();

    const wireApi = parseWireApi(
      await question("API, chat or responses (default chat): ")
    );

    const modelIds = (await question("Model IDs (comma-separated): "))
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);

    if (modelIds.length === 0) {
      writeLine("Enter at least one model id.\n");
      continue;
    }

    const customModels = validateCustomModels(
      modelIds.map((id, index) => {
        const model: CustomModelEntry = { id };

        if (index === 0) {
          model.default = true;
        }

        return model;
      })
    );

    const instance: ProviderInstance = {
      apiKey,
      baseUrl,
      createdAt: new Date().toISOString(),
      customModels,
      id: createProviderInstanceId(),
      label: displayName,
      type: "openai_compatible",
    };

    if (wireApi) {
      instance.wireApi = wireApi;
    }

    return instance;
  }
}
