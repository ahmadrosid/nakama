import uFuzzy from "@leeoniya/ufuzzy";
import type {
  ListUserOrgsResponse,
  ModelsResponse,
  ProfileSummary,
  ProviderModelOption,
  SessionSummary,
  ThinkingEffort,
} from "@nakama/core";
import { clampThinkingEffort } from "@nakama/core/thinking-effort";

function parseModelCommandArg(raw: string) {
  const trimmed = raw.trim();
  const separator = trimmed.indexOf("::");

  if (separator > 0) {
    return {
      modelId: trimmed.slice(separator + 2),
      providerId: trimmed.slice(0, separator),
    };
  }

  return { modelId: trimmed, providerId: null };
}

export function resolveModelSwitchTarget(
  cached: ModelsResponse,
  rawArg: string
): { providerId: string; modelId: string } | "unknown" | "ambiguous" {
  const { providerId: explicitProviderId, modelId } =
    parseModelCommandArg(rawArg);

  if (!modelId) {
    return "unknown";
  }

  if (explicitProviderId) {
    const match = cached.models.find(
      (model) =>
        model.id === modelId &&
        (model.providerId ?? model.provider) === explicitProviderId
    );

    if (match?.providerId) {
      return { modelId, providerId: match.providerId };
    }

    if (
      cached.providers.some((provider) => provider.id === explicitProviderId)
    ) {
      return { modelId, providerId: explicitProviderId };
    }

    return "unknown";
  }

  const matches = cached.models.filter((model) => model.id === modelId);

  if (matches.length === 1 && matches[0]!.providerId) {
    return { modelId, providerId: matches[0]!.providerId };
  }

  if (matches.length > 1) {
    const onCurrent = matches.find(
      (model) => model.providerId === cached.currentProviderId
    );

    if (onCurrent?.providerId) {
      return { modelId, providerId: onCurrent.providerId };
    }

    return "ambiguous";
  }

  if (cached.currentProviderId) {
    return { modelId, providerId: cached.currentProviderId };
  }

  return "unknown";
}

export function effectiveModelState(
  profile: ProfileSummary,
  models: ModelsResponse | null
) {
  if (!profile.model?.trim()) {
    return { modelId: null, providerId: models?.currentProviderId ?? null };
  }

  const { providerId, modelId } = parseModelCommandArg(profile.model);

  if (!modelId) {
    return { modelId: null, providerId: models?.currentProviderId ?? null };
  }

  if (providerId) {
    return { modelId, providerId };
  }

  const match = models?.models.find((model) => model.id === modelId);

  return {
    modelId,
    providerId: match?.providerId ?? models?.currentProviderId ?? null,
  };
}

/** The effort the active model gets, lower than the saved one when it stops sooner. */
export function effortForActiveModel(
  effort: ThinkingEffort,
  profile: ProfileSummary,
  models: ModelsResponse | null
): ThinkingEffort {
  const active = effectiveModelState(profile, models);

  const model = models?.models.find((entry) =>
    isActiveModelOption(entry, active)
  );

  return model ? clampThinkingEffort(effort, model.id, model.provider) : effort;
}

function isActiveModelOption(
  model: ProviderModelOption,
  active: { modelId: string | null; providerId: string | null }
): boolean {
  if (!active.modelId || model.id !== active.modelId) {
    return false;
  }

  if (!active.providerId) {
    return true;
  }

  return (model.providerId ?? model.provider) === active.providerId;
}

function formatModelCommandArg(model: ProviderModelOption): string {
  return model.providerId ? `${model.providerId}::${model.id}` : model.id;
}

export interface SlashCommand {
  description: string;
  name: string;
}

export interface PromptSuggestion {
  description: string;
  insertValue: string;
  label: string;
  submitOnEnter?: boolean;
}

const SLASH_COMMANDS: SlashCommand[] = [
  { description: "show commands", name: "/help" },
  { description: "attach image from clipboard", name: "/paste" },
  { description: "clear history", name: "/clear" },
  { description: "compact conversation history", name: "/compact" },
  { description: "continue an earlier chat", name: "/resume" },
  { description: "show server and model status", name: "/status" },
  { description: "draft an automation", name: "/create" },
  { description: "distill a reusable skill from sources", name: "/learn" },
  { description: "show or initialize profile soul files", name: "/soul" },
  { description: "show or initialize USER.md", name: "/user" },
  { description: "choose a model", name: "/model" },
  { description: "show or change extended thinking", name: "/thinking" },
  { description: "toggle layout debug overlay", name: "/debug" },
  { description: "show or switch bot profile", name: "/profile" },
  { description: "list or switch organizations", name: "/org" },
  { description: "quit", name: "/exit" },
];

const COMMANDS_WITH_ARGS = new Set([
  "/org",
  "/model",
  "/thinking",
  "/profile",
  "/resume",
  "/create",
  "/learn",
  "/soul",
  "/user",
]);

export function resolveSlashCommand(line: string): SlashCommand | null {
  return (
    SLASH_COMMANDS.find(
      ({ name }) =>
        line === name ||
        (COMMANDS_WITH_ARGS.has(name) && line.startsWith(`${name} `))
    ) ?? null
  );
}

const commandSearch = new uFuzzy({
  compare: () => 0,
  intraIns: Number.POSITIVE_INFINITY,
});

/** Chats that `/resume` offers: started by the user, newest first. */
export function resumableChats(
  sessions: SessionSummary[],
  currentSessionId?: string
): SessionSummary[] {
  return sessions
    .filter(
      (chat) =>
        chat.id !== currentSessionId &&
        // A sub-agent's chat has a parent but no branch point.
        (chat.parentSessionId === null || chat.branchMessageIndex !== null)
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function chatTitle(chat: SessionSummary): string {
  return (
    (chat.title ?? chat.preview ?? "").replace(/\s+/g, " ").trim() || "Untitled"
  );
}

export function formatChatAge(updatedAt: string, now = Date.now()): string {
  const minutes = Math.max(
    0,
    Math.floor((now - Date.parse(updatedAt)) / 60_000)
  );

  if (minutes < 1) {
    return "just now";
  }

  if (minutes < 60) {
    return `${minutes}m ago`;
  }

  const hours = Math.floor(minutes / 60);

  if (hours < 24) {
    return `${hours}h ago`;
  }

  const days = Math.floor(hours / 24);

  return days === 1 ? "yesterday" : `${days}d ago`;
}

export interface ResolveSuggestionsOptions {
  chats?: SessionSummary[];
  currentModel?: string | null;
  currentOrgId?: string | null;
  currentProfileId?: string | null;
  currentProviderId?: string | null;
  input: string;
  models?: ProviderModelOption[];
  orgs?: ListUserOrgsResponse["orgs"];
  profiles?: ProfileSummary[];
}

export function resolveSuggestions(
  options: ResolveSuggestionsOptions
): PromptSuggestion[] {
  const {
    chats = [],
    orgs = [],
    currentOrgId = null,
    input,
    models = [],
    currentModel = null,
    currentProviderId = null,
    profiles = [],
    currentProfileId = null,
  } = options;

  if (!input.startsWith("/")) {
    return [];
  }

  const orgMatch = input.match(/^\/org(?:\s+(.*))?$/);

  if (orgMatch) {
    const query = (orgMatch[1] ?? "").trim().toLowerCase();

    return orgs
      .filter((org) =>
        [org.id, org.slug, org.name].some((value) =>
          value.toLowerCase().includes(query)
        )
      )
      .map((org) => ({
        description: `${org.slug}${org.id === currentOrgId ? " (current)" : ""}`,
        insertValue: `/org ${org.id}`,
        label: org.name,
        submitOnEnter: orgMatch[1] === undefined ? undefined : true,
      }));
  }

  const profileMatch = input.match(/^\/profile(?:\s+(.*))?$/);

  if (profileMatch) {
    const query = (profileMatch[1] ?? "").trim().toLowerCase();

    return profiles
      .filter((profile) => {
        if (!query) {
          return true;
        }

        return (
          profile.id.toLowerCase().includes(query) ||
          profile.name.toLowerCase().includes(query)
        );
      })
      .map((profile) => {
        const markers = [
          profile.id === currentProfileId ? "current" : null,
          profile.isSuper ? "orchestrator" : null,
        ]
          .filter(Boolean)
          .join(", ");

        return {
          description: markers ? `(${markers})` : "",
          insertValue: `/profile ${profile.id}`,
          label: profile.name,
        };
      });
  }

  const modelMatch = input.match(/^\/model(?:\s+(.*))?$/);

  if (modelMatch) {
    const query = (modelMatch[1] ?? "").trim().toLowerCase();

    return models
      .filter((model) => {
        if (!query) {
          return true;
        }

        return (
          model.id.toLowerCase().includes(query) ||
          model.name.toLowerCase().includes(query) ||
          model.provider.toLowerCase().includes(query)
        );
      })
      .map((model) => {
        const active = { modelId: currentModel, providerId: currentProviderId };

        const markers = [
          isActiveModelOption(model, active) ? "current" : null,
          model.default ? "default" : null,
        ]
          .filter(Boolean)
          .join(", ");

        return {
          description: `${model.name} [${model.providerLabel ?? model.provider}]${markers ? ` (${markers})` : ""}`,
          insertValue: `/model ${formatModelCommandArg(model)}`,
          label: model.id,
          submitOnEnter: modelMatch[1] === undefined ? undefined : true,
        };
      });
  }

  const resumeMatch = input.match(/^\/resume(?:\s+(.*))?$/);

  if (resumeMatch) {
    const query = (resumeMatch[1] ?? "").trim().toLowerCase();

    return chats
      .filter((chat) =>
        [chat.id, chatTitle(chat)].some((value) =>
          value.toLowerCase().includes(query)
        )
      )
      .map((chat) => ({
        description: chatTitle(chat),
        insertValue: `/resume ${chat.id}`,
        label: formatChatAge(chat.updatedAt),
        submitOnEnter: resumeMatch[1] === undefined ? undefined : true,
      }));
  }

  const soulMatch = input.match(/^\/soul(?:\s+(.*))?$/);

  if (soulMatch) {
    const query = (soulMatch[1] ?? "").trim().toLowerCase();

    const subcommands = [
      {
        description: "scaffold soul templates for current profile",
        name: "init",
      },
    ];

    return subcommands.flatMap((command) =>
      !query || command.name.startsWith(query)
        ? [
            {
              description: command.description,
              insertValue: `/soul ${command.name}`,
              label: command.name,
            },
          ]
        : []
    );
  }

  const userMatch = input.match(/^\/user(?:\s+(.*))?$/);

  if (userMatch) {
    const query = (userMatch[1] ?? "").trim().toLowerCase();

    const subcommands = [
      { description: "scaffold USER.md template", name: "init" },
    ];

    return subcommands.flatMap((command) =>
      !query || command.name.startsWith(query)
        ? [
            {
              description: command.description,
              insertValue: `/user ${command.name}`,
              label: command.name,
            },
          ]
        : []
    );
  }

  if (input.includes(" ")) {
    return [];
  }

  let commands = SLASH_COMMANDS;

  if (input !== "/") {
    const needle = input.slice(1).toLowerCase().replace(/[-_]/g, "");

    const [indices, info, order] = commandSearch.search(
      SLASH_COMMANDS.map((command) =>
        command.name.slice(1).toLowerCase().replace(/[-_]/g, "")
      ),
      needle
    );

    const matches =
      info && order ? order.map((index) => info.idx[index]) : indices;

    commands = (matches ?? []).map((index) => SLASH_COMMANDS[index]);
  }

  return commands.map((command) => ({
    description: command.description,
    insertValue: COMMANDS_WITH_ARGS.has(command.name)
      ? `${command.name} `
      : command.name,
    label: command.name,
  }));
}

export function formatSlashCommands(): string {
  return SLASH_COMMANDS.map(
    (command) => `${command.name.padEnd(16)} ${command.description}`
  ).join("\n");
}
