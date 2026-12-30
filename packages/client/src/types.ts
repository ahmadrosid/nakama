import type {
  AgentQuestionnaire,
  AgentTodo,
  AutomationDefinition,
  ChatContextUsage,
  ChatMessage,
  ChatUsage,
  CompactionResponse,
  ImageAttachment,
  PermissionRequest,
  SendMessageInput,
  SendMessageRequest,
} from "@nakama/core/contract";

/** `total` is 0 when the size is unknown. */
export type TransferProgress = (loaded: number, total: number) => void;

export interface NakamaClientOptions {
  authToken?: string;
  baseUrl?: string;
  /** Browser-style origin for OAuth callbacks when this client has no window (e.g. Telegram bridge). */
  clientOrigin?: string;
  credentials?: RequestCredentials;
  fetch?: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>;
  orgId?: string | null;
  /** Reload this server's bearer token after a request returns 401. Leave unset for any server but the local one. */
  reloadAuthToken?: () => Promise<string | null>;
}

export type StreamHandler = (delta: string) => void;

export type JsonValue =
  | boolean
  | null
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export interface StreamHandlers {
  onChunk: StreamHandler;
  onContextUsage?: (usage: ChatContextUsage) => void;
  /** Only called when the server sends its terminal done event. */
  onDone?: (reply: string) => void;
  /** Only called when the server sends its terminal error event. */
  onError?: (error: string) => void;
  onPermissionUpdated?: (request: PermissionRequest | null) => void;
  onPlanUpdated?: (plan: string) => void;
  /** The provider failed or stayed silent, and the same request runs again. */
  onProviderRetry?: () => void;
  onQuestionnaireUpdated?: (questionnaire: AgentQuestionnaire | null) => void;
  onSubAgentActivity?: (event: {
    parentToolCallId: string;
    label: string;
    sessionId?: string;
  }) => void;
  onThinking?: StreamHandler;
  onTodosUpdated?: (todos: AgentTodo[]) => void;
  onToolEnd?: (event: {
    toolGroupId?: string;
    toolCallId: string;
    tool: string;
    result: unknown;
    images?: ImageAttachment[];
  }) => void;
  onToolInputDelta?: (event: {
    toolCallId: string;
    toolGroupId?: string;
    tool: string;
    delta: string;
    accumulatedArguments?: string;
  }) => void;
  onToolStart?: (event: {
    toolCallId: string;
    toolGroupId?: string;
    tool: string;
    input: Record<string, JsonValue>;
  }) => void;
  onUsage?: (usage: ChatUsage) => void;
}

export type SendMessageArg = string | SendMessageInput;

export interface SendStreamOptions {
  /** The server took the message: its turn runs from here. */
  onOpen?: () => void;
  signal?: AbortSignal;
  whatsappContextToken?: string;
  whatsappMessage?: SendMessageRequest["whatsappMessage"];
}

export interface RemoteChatSession {
  clear(): Promise<void>;
  compact(options?: { force?: boolean }): Promise<CompactionResponse>;
  createAutomation(prompt: string): Promise<AutomationDefinition>;
  getMessages(options?: { signal?: AbortSignal }): Promise<ChatMessage[]>;
  id: string;
  purge(): Promise<void>;
  send(input: SendMessageArg): Promise<string>;
  sendStream(
    input: SendMessageArg,
    handler: StreamHandler | StreamHandlers,
    options?: SendStreamOptions
  ): Promise<string>;
  subscribeStream(
    handler: StreamHandler | StreamHandlers,
    options?: SendStreamOptions
  ): Promise<{ reconnected: boolean; reply?: string }>;
}
