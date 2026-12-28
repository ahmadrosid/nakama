import type {
  AcpSessionCommand,
  ChatUsage,
  CheckProviderResponse,
  ProviderModelOption,
  SkillSummary,
} from "@nakama/core/contract";
import { MAX_IMAGE_BYTES } from "@nakama/core/message-content";
import { Button } from "@nakama/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@nakama/ui/command";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@nakama/ui/popover";
import { Spinner } from "@nakama/ui/spinner";
import { toast } from "@nakama/ui/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "@nakama/ui/tooltip";
import { cn } from "@nakama/ui/utils";
import { useQuery } from "@tanstack/react-query";
import {
  Add01Icon,
  Alert02Icon,
  ArrowDown01Icon,
  ArrowExpand01Icon,
  ArrowRight01Icon,
  ArrowShrink02Icon,
  ArrowUp02Icon,
  Cancel01Icon,
  CheckListIcon,
  CommandIcon,
  CommandLineIcon,
  DashboardSpeed01Icon,
  File01Icon,
  Folder01Icon,
  Image01Icon,
  Plug01Icon,
  PuzzleIcon,
  Refresh04Icon,
  Settings01Icon,
  SlidersHorizontalIcon,
  Tick02Icon,
  WifiOff01Icon,
} from "hugeicons-react";
import {
  createContext,
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  type RefCallback,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  type AttachmentsContext,
  PromptInput,
  PromptInputBody,
  PromptInputFooter,
  PromptInputHeader,
  PromptInputSubmit,
  PromptInputTextarea,
  usePromptInputAttachments,
  usePromptInputController,
} from "@/components/ai-elements/prompt-input";
import {
  type PermissionControl,
  PermissionPicker,
} from "@/components/CodeModeComposerMenus";
import {
  ChatMessageQueuePanel,
  type QueuedComposerMessage,
} from "@/components/chat/ChatMessageQueuePanel";
import { ChatAddCapabilitiesDialogs } from "@/components/chat/chat-add-capabilities-dialogs";
import { ChatContextUsageRing } from "@/components/chat/chat-context-usage";
import { ChatSkillPicker } from "@/components/chat/chat-skill-picker";
import { ChatSkillTokenOverlay } from "@/components/chat/chat-skill-token-overlay";
import { ImageAttachmentPreview } from "@/components/chat/image-attachment-preview";
import { TextAttachmentPreview } from "@/components/chat/text-attachment-preview";
import { ModelLogo } from "@/components/coding-agent-logos";
import { useAuth } from "@/context/use-auth";
import { useOptionalChatAttachmentPanel } from "@/context/use-chat-attachment-panel";
import {
  useMcpServersQuery,
  useProfileQuery,
  useSkillsQuery,
  useToolsQuery,
} from "@/hooks/use-app-queries";
import { pluginAgentAccessState, useOrgPlugins } from "@/hooks/use-plugins";
import {
  useAssignMcpServerMutation,
  useUnassignMcpServerMutation,
} from "@/hooks/use-resource-mutations";
import type { ChatStatus, FileUIPart } from "@/lib/ai-ui-types";
import {
  type ComposerAddCommandAction,
  type ComposerOpenPlugin,
  type ComposerSuggestion,
  filterComposerMentionSuggestions,
  filterComposerSlashSuggestions,
  findActiveSkillSlashRange,
  getLeadingCommand,
  matchComposerAddCommand,
  matchComposerBtwCommand,
  matchComposerLearningLoopCommand,
  matchComposerOpenCommand,
  matchComposerPlanCommand,
  replaceSlashRangeWithReservedCommand,
  replaceSlashRangeWithSkillInvocation,
  type SkillSlashRange,
} from "@/lib/chat-composer-skills";
import type { ChatContextUsage } from "@/lib/chat-context-usage";
import { storeComposerDraft } from "@/lib/chat-history";
import {
  ALL_ATTACHMENT_ACCEPT,
  isImageFilePart,
  MAX_FOLDER_FILES,
  selectFolderFiles,
} from "@/lib/chat-images";
import {
  composerHitTargetClass,
  composerIconButtonClass,
  composerInputGroupClass,
  composerShellClass,
  composerShellCompactClass,
  composerShellMultiLineClass,
  composerShellSingleLineClass,
  composerToolbarClass,
} from "@/lib/chat-stream";
import { formatError } from "@/lib/client";
import { prepareChatUploadFiles } from "@/lib/compress-image";
import {
  MCP_SERVER_PROPOSAL_EVENT,
  type McpServerProposal,
  parseMcpServerProposal,
} from "@/lib/mcp-config-import";
import { encodeModelSelection } from "@/lib/models";
import {
  canOpenPage,
  enabledPluginNavEntries,
  PAGE_PATHS,
  profilePath,
} from "@/lib/navigation";
import {
  isPastedTextDocument,
  LONG_PASTE_WORD_THRESHOLD,
} from "@/lib/pasted-text";
import { queryKeys } from "@/lib/query-keys";
import { THINKING_EFFORT_OPTIONS } from "@/lib/thinking-settings";
import { PluginView } from "@/pages/PluginPage";
import { ChatDictationButton } from "./chat-dictation-button";
import { ChatComposerError, ChatTips } from "./chat-tips";

interface ChatComposerBaseProps {
  busy: boolean;
  canStop: boolean;
  chatStatus: ChatStatus;
  className?: string;
  disabled?: boolean;
  draftStorageKey?: string | null;
  error: string | null;
  footerClassName?: string;
  onEditQueuedMessage?: (id: string, text: string) => void;
  onRemoveQueuedMessage?: (id: string) => void;
  onSendQueuedMessageNow?: (id: string) => void;
  onStop?: () => void;
  onSubmit: (text: string, files: FileUIPart[]) => void;
  placeholder?: string;
  /**
   * Owned by the caller so it survives the composer remounting when the
   * first send in a new chat changes `session` from null to a real id.
   */
  promptHistoryRef?: RefObject<string[]>;
  queuedMessages?: QueuedComposerMessage[];
}

interface ChatComposerMinimalProps extends ChatComposerBaseProps {
  variant: "minimal";
}

interface ChatComposerFullProps extends ChatComposerBaseProps {
  /** Slash commands the chat's coding agent runs itself. */
  agentCommands?: AcpSessionCommand[];
  availableSkills?: SkillSummary[];
  contextUsage?: ChatContextUsage | null;
  currentModelSelection: string | null;
  headerNotice?: ReactNode;
  /** Set on the main chat page: `/btw …` opens a side chat with the question. */
  onBtw?: (question: string) => void;
  onConnectProvider?: () => void;
  /** Turns plan mode off, from the Plan chip. */
  onLeavePlanMode?: () => void;
  onModelChange: (selection: string) => void;
  /**
   * Set in a chat with plan mode: runs a sent `/plan …`. False when it cannot
   * run now, so the text stays in the box.
   */
  onPlan?: (task: string, files: FileUIPart[]) => boolean;
  onThinkingEffortChange?: (effort: string) => void;
  /**
   * Puts the model picker, and a code chat's permission mode, in a bar under
   * the box. The box keeps the + and send buttons.
   */
  optionsBelow?: boolean;
  /** The mode the bar shows, with `optionsBelow`. Set only in a code chat. */
  permission?: PermissionControl;
  /** Shows the Plan chip in the bar, with `optionsBelow`. */
  planMode?: boolean;
  primarySupportsVision?: boolean;
  profileId?: string | null;
  profileModelId?: string | null;
  providerConfigured?: boolean;
  providerModelGroups: Array<{
    providerId: string;
    providerLabel: string;
    models: ProviderModelOption[];
  }>;
  renderModelLabel: (selection: string | null) => string | null;
  sessionUsage?: ChatUsage | null;
  showOfflineHint?: boolean;
  showTips?: boolean;
  /**
   * Puts the text and the buttons in one row, for an open chat. Text that
   * needs a second line moves the buttons to a row under it.
   */
  singleLine?: boolean;
  thinkingEffort?: string;
  thinkingEffortDisabled?: boolean;
  /** Overrides the built-in low/medium/high list, for ACP agents that offer their own levels. */
  thinkingEffortOptions?: Array<{ label: string; value: string }>;
  thinkingEffortVisible?: boolean;
  variant?: "full";
}

export type ChatComposerProps =
  | ChatComposerMinimalProps
  | ChatComposerFullProps;

const EMPTY_QUEUED_MESSAGES: QueuedComposerMessage[] = [];

const EMPTY_SKILLS: SkillSummary[] = [];

const NO_AGENT_COMMANDS: AcpSessionCommand[] = [];

/** What sits around the box: a notice above it, the error, and with `tray` a gray tray that also holds the options bar. */
function ChatComposerFrame({
  children,
  error,
  headerNotice,
  showTips,
  tray,
}: {
  children: ReactNode;
  error: string | null;
  headerNotice?: ReactNode;
  showTips: boolean;
  tray: boolean;
}) {
  const notice = headerNotice || (showTips ? <ChatTips /> : null);

  return (
    <>
      {error ? null : notice}
      <div className={tray ? "relative rounded-2xl bg-muted p-1" : undefined}>
        {error ? (
          <div className={tray ? "px-3 pt-2.5" : undefined}>
            <ChatComposerError message={error} />
          </div>
        ) : null}
        {children}
      </div>
    </>
  );
}

function ChatComposerOfflineHint({
  onConnectProvider,
}: {
  onConnectProvider?: () => void;
}) {
  return (
    <div
      className="mx-4 mb-2 flex flex-col gap-2 rounded-xl border border-amber-500/25 bg-amber-500/5 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between"
      role="status"
    >
      <div className="flex min-w-0 items-start gap-2">
        <Alert02Icon
          aria-hidden="true"
          className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300"
        />
        <div className="min-w-0 space-y-0.5">
          <p className="font-semibold text-foreground text-sm">
            One more step to start chatting
          </p>
          <p className="text-muted-foreground text-sm">
            Connect an AI service so Nakama can respond to your messages.
          </p>
        </div>
      </div>
      <Button
        className="shrink-0 self-start sm:self-auto"
        onClick={onConnectProvider}
        size="sm"
        type="button"
      >
        Set up AI
      </Button>
    </div>
  );
}

const FULL_TEXTAREA_CLASS =
  "max-h-36 min-h-9 px-1 py-1 text-base leading-relaxed [scrollbar-gutter:stable] placeholder:text-muted-foreground sm:min-h-8 sm:text-sm";

/** As tall as the buttons beside it, so one line of text sits level with them. */
const SINGLE_LINE_TEXTAREA_CLASS =
  "max-h-36 min-h-8 py-1 pr-1 pl-0 text-base leading-6 [scrollbar-gutter:stable] placeholder:text-muted-foreground sm:text-sm";

/** Starts level with the + under it. */
const MULTI_LINE_TEXTAREA_CLASS =
  "max-h-36 min-h-6 px-2.5 py-0 text-base leading-6 [scrollbar-gutter:stable] placeholder:text-muted-foreground sm:text-sm";

/** One line of SINGLE_LINE_TEXTAREA_CLASS is 32px high, and two are 56px. */
const SINGLE_LINE_MAX_HEIGHT = 40;

const MINIMAL_TEXTAREA_CLASS =
  "max-h-32 min-h-10 px-1 py-1.5 text-sm leading-relaxed [scrollbar-gutter:stable] placeholder:text-muted-foreground";

function composerLayoutClasses(
  isMinimal: boolean,
  singleLine: boolean,
  multiLine: boolean
) {
  if (isMinimal) {
    return {
      body: undefined,
      footer: "justify-end pt-1.5",
      shell: composerShellCompactClass,
      textarea: MINIMAL_TEXTAREA_CLASS,
    };
  }

  if (singleLine && multiLine) {
    return {
      body: undefined,
      footer: "flex-nowrap items-center gap-1.5",
      shell: composerShellMultiLineClass,
      textarea: MULTI_LINE_TEXTAREA_CLASS,
    };
  }

  if (singleLine) {
    return {
      body: "block min-w-40 flex-1",
      footer: "contents",
      shell: composerShellSingleLineClass,
      textarea: SINGLE_LINE_TEXTAREA_CLASS,
    };
  }

  return {
    body: undefined,
    footer: "flex-nowrap items-center gap-1.5 pt-1",
    shell: composerShellClass,
    textarea: FULL_TEXTAREA_CLASS,
  };
}

function ChatComposerBarePrompt({
  availableSkills,
  busy,
  canStop,
  chatStatus,
  disabled,
  displayError,
  footerClassName,
  headerNotice,
  isMinimal,
  onAddCommand,
  onStop,
  onSubmit,
  placeholder,
  primarySupportsVision,
  fullProps,
  setAttachmentError,
  showTips,
  skillPickerKey,
}: {
  availableSkills: SkillSummary[];
  busy: boolean;
  canStop: boolean;
  chatStatus: ChatStatus;
  disabled: boolean;
  displayError: string | null;
  footerClassName?: string;
  headerNotice?: ReactNode;
  isMinimal: boolean;
  onAddCommand?: (action: ComposerAddCommandAction) => void;
  onStop?: () => void;
  onSubmit: (text: string, files: FileUIPart[]) => void;
  placeholder: string;
  primarySupportsVision?: boolean;
  fullProps?: ChatComposerFullProps;
  setAttachmentError: (message: string | null) => void;
  showTips: boolean;
  skillPickerKey: string;
}) {
  const [dictationActive, setDictationActive] = useState(false);
  const [multiLine, setMultiLine] = useState(false);
  const singleLine = fullProps?.singleLine === true;
  const classes = composerLayoutClasses(isMinimal, singleLine, multiLine);

  return (
    <ChatComposerFrame
      error={displayError}
      headerNotice={headerNotice}
      showTips={showTips}
      tray={fullProps?.optionsBelow === true}
    >
      <PromptInput
        accept={isMinimal ? undefined : ALL_ATTACHMENT_ACCEPT}
        className={classes.shell}
        inputGroupClassName={composerInputGroupClass}
        maxFileSize={isMinimal ? undefined : MAX_IMAGE_BYTES}
        maxFiles={isMinimal ? undefined : MAX_FOLDER_FILES}
        multiple={!isMinimal}
        onError={
          isMinimal
            ? undefined
            : (attachmentErr) => setAttachmentError(attachmentErr.message)
        }
        onSubmit={({ text, files }) => {
          if (dictationActive) {
            return;
          }

          setAttachmentError(null);
          onSubmit(text.trim(), files);
        }}
        prepareFiles={isMinimal ? undefined : prepareChatUploadFiles}
        rimActive={busy}
      >
        {isMinimal ? null : (
          <ChatAttachmentHeader primarySupportsVision={primarySupportsVision} />
        )}
        <PromptInputBody className={classes.body}>
          <ChatComposerTextarea
            availableSkills={availableSkills}
            className={classes.textarea}
            disabled={disabled}
            key={skillPickerKey}
            longPasteWordThreshold={
              isMinimal ? undefined : LONG_PASTE_WORD_THRESHOLD
            }
            onAddCommand={onAddCommand}
            onMultiLineChange={singleLine ? setMultiLine : undefined}
            placeholder={placeholder}
          />
        </PromptInputBody>
        <PromptInputFooter
          className={cn(
            "w-full border-0 px-0 py-0",
            classes.footer,
            footerClassName
          )}
        >
          {isMinimal || !fullProps ? (
            <div className="ml-auto flex shrink-0 items-center gap-1.5">
              <ChatDictationButton
                disabled={disabled}
                onActiveChange={setDictationActive}
              />

              {dictationActive && !canStop ? null : (
                <ChatComposerSubmitButton
                  busy={busy}
                  canStop={canStop}
                  chatStatus={chatStatus}
                  dictationActive={dictationActive}
                  disabled={disabled}
                  onStop={onStop}
                />
              )}
            </div>
          ) : (
            <ChatComposerFullFooter
              busy={busy}
              canStop={canStop}
              chatStatus={chatStatus}
              dictationActive={dictationActive}
              disabled={disabled}
              onDictationActiveChange={setDictationActive}
              oneRow={singleLine && !multiLine}
              onStop={onStop}
              props={fullProps}
            />
          )}
        </PromptInputFooter>
      </PromptInput>
      <ChatComposerOptionsBar
        busy={busy}
        disabled={disabled}
        props={fullProps}
      />
    </ChatComposerFrame>
  );
}

function isFullComposer(
  props: ChatComposerProps
): props is ChatComposerFullProps {
  return props.variant !== "minimal";
}

function resolveChatComposerLayout(
  props: ChatComposerProps,
  enableAddCommands = false
) {
  const isMinimal = props.variant === "minimal";
  const queuedMessages = props.queuedMessages ?? EMPTY_QUEUED_MESSAGES;

  const availableSkills = isMinimal
    ? EMPTY_SKILLS
    : (props.availableSkills ?? EMPTY_SKILLS);

  return {
    availableSkills,
    disabled: props.disabled ?? false,
    enableAddCommands: !isMinimal && enableAddCommands,
    isMinimal,
    placeholder: props.placeholder ?? "Do anything...",
    queuedMessages,
    showOfflineHint: !isMinimal && props.showOfflineHint === true,
    showTips: !isMinimal && props.showTips === true,
    skillPickerKey: availableSkills.map((skill) => skill.id).join("\0"),
  };
}

function ChatComposerMain({
  displayError,
  layout,
  onAddCommand,
  props,
  setAttachmentError,
}: {
  displayError: string | null;
  layout: ReturnType<typeof resolveChatComposerLayout>;
  onAddCommand: (action: ComposerAddCommandAction) => void;
  props: ChatComposerProps;
  setAttachmentError: (message: string | null) => void;
}) {
  const promptProps = {
    availableSkills: layout.availableSkills,
    busy: props.busy,
    canStop: props.canStop,
    chatStatus: props.chatStatus,
    disabled: layout.disabled,
    displayError,
    footerClassName: props.footerClassName,
    headerNotice: isFullComposer(props) ? props.headerNotice : undefined,
    onAddCommand: layout.enableAddCommands ? onAddCommand : undefined,
    onStop: props.onStop,
    onSubmit: props.onSubmit,
    placeholder: layout.placeholder,
    setAttachmentError,
    showTips: layout.showTips,
    skillPickerKey: layout.skillPickerKey,
  };

  const queue = layout.isMinimal ? null : (
    <ChatMessageQueuePanel
      messages={layout.queuedMessages}
      onEdit={props.onEditQueuedMessage}
      onRemove={props.onRemoveQueuedMessage}
      onSendNow={props.onSendQueuedMessageNow}
    />
  );

  return (
    <>
      {queue}
      <ChatComposerBarePrompt
        {...promptProps}
        fullProps={isFullComposer(props) ? props : undefined}
        isMinimal={layout.isMinimal}
        primarySupportsVision={
          isFullComposer(props) ? props.primarySupportsVision : undefined
        }
      />
    </>
  );
}

const NO_OPEN_PLUGINS: ComposerOpenPlugin[] = [];

/** Enabled plugin pages whose tools or skills the agent has, for `/open`. */
function useAgentPluginViews(profileId: string | null): ComposerOpenPlugin[] {
  const plugins = useOrgPlugins();
  const profile = useProfileQuery(profileId);
  const enabled = Boolean(profileId);
  const tools = useToolsQuery({ enabled });
  const skills = useSkillsQuery({ enabled });

  if (!(profile.data && plugins.data && tools.data && skills.data)) {
    return NO_OPEN_PLUGINS;
  }

  const resources = { skills: skills.data, tools: tools.data };

  return enabledPluginNavEntries(plugins.data).flatMap(({ label, pluginId }) =>
    pluginAgentAccessState(profile.data, pluginId, resources).assigned > 0
      ? [{ label, pluginId }]
      : []
  );
}

/** Expand control for a plugin page in the side panel, like the artifact preview. */
function PluginPanelExpandButton({ panelId }: { panelId: string }) {
  const panel = useOptionalChatAttachmentPanel();
  const fullscreen = panel?.isFullscreen ?? false;

  return (
    <Button
      aria-label={fullscreen ? "Exit fullscreen" : "Enter fullscreen"}
      onClick={() =>
        panel?.update(panelId, {
          fullscreen: !fullscreen,
          resizable: fullscreen,
        })
      }
      size="icon-sm"
      title={fullscreen ? "Exit fullscreen" : "Fullscreen"}
      type="button"
      variant="ghost"
    >
      {fullscreen ? (
        <ArrowShrink02Icon aria-hidden className="size-4" />
      ) : (
        <ArrowExpand01Icon aria-hidden className="size-4" />
      )}
    </Button>
  );
}

/** Plugin pages `/open` lists for the active agent, and how to show one. */
const OpenPluginContext = createContext<{
  /** Opens the add-plugin dialog. Null when the user cannot assign tools. */
  onAdd: (() => void) | null;
  open: (plugin: ComposerOpenPlugin) => void;
  plugins: ComposerOpenPlugin[];
}>({ onAdd: null, open: () => undefined, plugins: NO_OPEN_PLUGINS });

function composerBtwHandler(props: ChatComposerProps) {
  return isFullComposer(props) ? props.onBtw : undefined;
}

/** Opens the side chat for a sent `/btw …`. True when it did. */
function runBtwCommand(
  text: string,
  onBtw: ((question: string) => void) | undefined
): boolean {
  const question = onBtw ? matchComposerBtwCommand(text) : null;

  if (question === null) {
    return false;
  }

  onBtw?.(question);

  return true;
}

function composerPlanHandler(props: ChatComposerProps) {
  return isFullComposer(props) ? props.onPlan : undefined;
}

/** Agent whose MCP servers the + menu can switch, and how to add one. Null hides Connectors. */
const ConnectorsContext = createContext<{
  onAdd: () => void;
  profileId: string;
} | null>(null);

/** True when `/btw` is offered: only the composer that can open a side chat. */
const BtwCommandContext = createContext(false);

/** True when `/plan` is offered: only a chat that has plan mode. */
const PlanCommandContext = createContext(false);

const AgentCommandsContext = createContext(NO_AGENT_COMMANDS);

const PromptHistoryContext = createContext<{
  promptHistoryRef: RefObject<string[]>;
  historyPointer: number | null;
  setHistoryPointer: (pointer: number | null) => void;
}>({
  historyPointer: null,
  promptHistoryRef: { current: [] },
  setHistoryPointer: () => undefined,
});

const CommandPrefixContext = createContext<{
  prefix: string | null;
  setPrefix: (prefix: string | null) => void;
}>({ prefix: null, setPrefix: () => undefined });

/** Selected leading command, drawn over the textarea's first line; its text lives outside the textarea. */
function ChatComposerCommandToken({
  className,
  name,
  scrollTop,
  tokenRef,
}: {
  className: string;
  name: string;
  scrollTop: number;
  tokenRef: RefCallback<HTMLSpanElement>;
}) {
  return (
    <div
      className={cn(
        className,
        "pointer-events-none absolute inset-x-0 top-0 z-10 min-h-0 overflow-hidden"
      )}
      style={
        scrollTop ? { transform: `translateY(${-scrollTop}px)` } : undefined
      }
    >
      <span
        className="inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400"
        key={name}
        ref={tokenRef}
      >
        <CommandIcon aria-hidden className="size-3.5 shrink-0" />
        {name}
      </span>
    </div>
  );
}

/** Leading command state: moves a finished command out of the text, indents the first line, and removes it on Escape or Backspace at the start. */
function useCommandPrefix({
  availableSkills,
  className,
}: {
  availableSkills: SkillSummary[];
  className: string;
}) {
  const { value, setInput } = usePromptInputController().textInput;
  const { prefix, setPrefix } = useContext(CommandPrefixContext);
  const [prefixIndent, setPrefixIndent] = useState(0);

  const prefixCommand = prefix
    ? getLeadingCommand(prefix, availableSkills)
    : null;

  // Move a finished leading command (`/learn `, `/skill name `) out of the text.
  useEffect(() => {
    const command = getLeadingCommand(value, availableSkills);
    const next = command ? value[command.range.end] : undefined;

    if (!(command && next && /\s/.test(next))) {
      return;
    }

    setPrefix(value.slice(command.range.start, command.range.end));
    setInput(value.slice(command.range.end).replace(/^[ \t]/, ""));
  }, [availableSkills, setInput, setPrefix, value]);

  const removePrefixOnKey = (
    event: KeyboardEvent<HTMLTextAreaElement>
  ): boolean => {
    const { selectionEnd, selectionStart } = event.currentTarget;

    const atStart =
      event.key === "Backspace" && selectionStart === 0 && selectionEnd === 0;

    if (!(prefix && (event.key === "Escape" || atStart))) {
      return false;
    }

    event.preventDefault();
    setPrefix(null);

    return true;
  };

  // The textarea's first line starts after the token; `key={name}` re-measures a new command.
  const measureToken = useCallback((node: HTMLSpanElement | null) => {
    setPrefixIndent(node ? node.offsetWidth + 6 : 0);
  }, []);

  const indentStyle: Record<string, string> | undefined =
    prefixIndent > 0 ? { "--command-indent": `${prefixIndent}px` } : undefined;

  return {
    indentStyle,
    prefixName: prefixCommand?.range.name ?? null,
    removePrefixOnKey,
    measureToken,
    textClassName: cn(
      className,
      prefixIndent > 0 && "indent-(--command-indent)"
    ),
  };
}

/** `/open` state for the composer: the agent's plugin pages, shown or hidden in the side panel. */
function useOpenPluginContext(profileId: string | null) {
  const panel = useOptionalChatAttachmentPanel();

  const openPlugins = useAgentPluginViews(panel ? profileId : null);

  return useMemo(
    () => ({
      open: (plugin: ComposerOpenPlugin) => {
        const id = `plugin:${plugin.pluginId}`;

        // A second /open for the same plugin closes it, like a toggle.
        if (panel?.activeId === id) {
          panel.hide(id);

          return;
        }

        panel?.show({
          bodyClassName: "flex flex-col overflow-hidden p-0",
          content: (
            <PluginView inlineHeaderActions pluginId={plugin.pluginId} />
          ),
          defaultWidth: 768,
          fullscreen: false,
          headerActions: <PluginPanelExpandButton panelId={id} />,
          id,
          resizable: true,
          title: plugin.label,
        });
      },
      plugins: openPlugins,
    }),
    [openPlugins, panel]
  );
}

function composerAgentCommands(props: ChatComposerProps): AcpSessionCommand[] {
  return isFullComposer(props)
    ? (props.agentCommands ?? NO_AGENT_COMMANDS)
    : NO_AGENT_COMMANDS;
}

export function ChatComposer(props: ChatComposerProps) {
  const { activeOrg, updateOrg, user } = useAuth();
  const { textInput } = usePromptInputController();
  const ownPromptHistoryRef = useRef<string[]>([]);
  const promptHistoryRef = props.promptHistoryRef ?? ownPromptHistoryRef;
  const [historyPointer, setHistoryPointer] = useState<number | null>(null);

  const promptHistoryContext = useMemo(
    () => ({ historyPointer, promptHistoryRef, setHistoryPointer }),
    [historyPointer, promptHistoryRef]
  );

  const [addDialog, setAddDialog] = useState<ComposerAddCommandAction | null>(
    null
  );

  const [commandPrefix, setCommandPrefix] = useState<string | null>(null);

  const commandContext = useMemo(
    () => ({ prefix: commandPrefix, setPrefix: setCommandPrefix }),
    [commandPrefix]
  );

  useEffect(() => {
    storeComposerDraft(
      props.draftStorageKey ?? null,
      commandPrefix ? `${commandPrefix} ${textInput.value}` : textInput.value
    );
  }, [commandPrefix, props.draftStorageKey, textInput.value]);

  function clearDraft() {
    if (!props.draftStorageKey) {
      return;
    }

    storeComposerDraft(props.draftStorageKey, "");
    textInput.clear();
  }

  const openAddCommand = useCallback((action: ComposerAddCommandAction) => {
    setAddDialog(action);
  }, []);

  const openPluginContext = useOpenPluginContext(
    isFullComposer(props) ? (props.profileId ?? null) : null
  );

  const onBtw = composerBtwHandler(props);
  const onPlan = composerPlanHandler(props);

  const canAddCapabilities =
    isFullComposer(props) &&
    Boolean(props.profileId) &&
    !(props.disabled ?? false) &&
    user?.isPlatformAdmin === true;

  const [mcpPrefill, setMcpPrefill] = useState<McpServerProposal | null>(null);

  const composerProps: ChatComposerProps = {
    ...props,
    onSubmit: (typedText, files) => {
      const text = commandPrefix
        ? `${commandPrefix} ${typedText}`.trim()
        : typedText;

      setCommandPrefix(null);

      if (runBtwCommand(text, onBtw)) {
        clearDraft();

        return;
      }

      const planTask = onPlan ? matchComposerPlanCommand(text) : null;

      if (onPlan && planTask !== null) {
        if (!onPlan(planTask, files)) {
          // The prompt form keeps the text and files of a submit that throws.
          throw new Error("Plan mode cannot start now.");
        }

        promptHistoryRef.current.push(text);
        setHistoryPointer(null);
        clearDraft();

        return;
      }

      const openCommand = matchComposerOpenCommand(
        text,
        openPluginContext.plugins
      );

      if (openCommand) {
        clearDraft();
        openPluginContext.open(openCommand);

        return;
      }

      if (matchComposerLearningLoopCommand(text)) {
        clearDraft();

        if (!activeOrg) {
          toast("Select an organization before enabling the learning loop.");

          return;
        }

        void updateOrg(activeOrg.id, { skillsPostTurnReview: true })
          .then(() => toast("Learning loop activated."))
          .catch((error) => toast(formatError(error)));

        return;
      }

      const addCommand = canAddCapabilities
        ? matchComposerAddCommand(text)
        : null;

      if (addCommand) {
        clearDraft();
        openAddCommand(addCommand);

        return;
      }

      promptHistoryRef.current.push(text);
      setHistoryPointer(null);
      clearDraft();
      props.onSubmit(text, files);
    },
  };

  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const displayError = props.error ?? attachmentError;

  const layout = resolveChatComposerLayout(composerProps, canAddCapabilities);

  const addProfileId =
    isFullComposer(composerProps) && layout.enableAddCommands
      ? (composerProps.profileId ?? null)
      : null;

  // A Connect card in a chat message opens the Add MCP server dialog filled.
  useEffect(() => {
    if (!addProfileId) {
      return;
    }

    function onProposal(event: Event) {
      const proposal =
        event instanceof window.CustomEvent
          ? parseMcpServerProposal(event.detail)
          : null;

      if (proposal) {
        event.preventDefault();
        setMcpPrefill(proposal);
        setAddDialog("add-mcp");
      }
    }

    window.addEventListener(MCP_SERVER_PROPOSAL_EVENT, onProposal);

    return () =>
      window.removeEventListener(MCP_SERVER_PROPOSAL_EVENT, onProposal);
  }, [addProfileId]);

  const connectorsContext = useMemo(
    () =>
      addProfileId
        ? { onAdd: () => openAddCommand("add-mcp"), profileId: addProfileId }
        : null,
    [addProfileId, openAddCommand]
  );

  const pluginsMenuContext = useMemo(
    () => ({
      ...openPluginContext,
      onAdd: addProfileId ? () => openAddCommand("add-plugin") : null,
    }),
    [addProfileId, openAddCommand, openPluginContext]
  );

  return (
    <CommandPrefixContext.Provider value={commandContext}>
      <AgentCommandsContext.Provider value={composerAgentCommands(props)}>
        <BtwCommandContext.Provider value={Boolean(onBtw)}>
          <PlanCommandContext.Provider value={Boolean(onPlan)}>
            <OpenPluginContext.Provider value={pluginsMenuContext}>
              <ConnectorsContext.Provider value={connectorsContext}>
                <PromptHistoryContext.Provider value={promptHistoryContext}>
                  <div className={cn("w-full shrink-0", props.className)}>
                    {layout.showOfflineHint && isFullComposer(props) ? (
                      <ChatComposerOfflineHint
                        onConnectProvider={props.onConnectProvider}
                      />
                    ) : null}
                    <ChatComposerMain
                      displayError={displayError}
                      layout={layout}
                      onAddCommand={openAddCommand}
                      props={composerProps}
                      setAttachmentError={setAttachmentError}
                    />
                    {addProfileId ? (
                      <ChatAddCapabilitiesDialogs
                        mcpOpen={addDialog === "add-mcp"}
                        mcpPrefill={mcpPrefill}
                        onMcpOpenChange={(open) => {
                          setAddDialog(open ? "add-mcp" : null);

                          if (!open) {
                            setMcpPrefill(null);
                          }
                        }}
                        onPluginOpenChange={(open) =>
                          setAddDialog(open ? "add-plugin" : null)
                        }
                        onSkillOpenChange={(open) => {
                          setAddDialog(open ? "add-skill" : null);
                        }}
                        onToolOpenChange={(open) => {
                          setAddDialog(open ? "add-tool" : null);
                        }}
                        pluginOpen={addDialog === "add-plugin"}
                        profileId={addProfileId}
                        skillOpen={addDialog === "add-skill"}
                        toolOpen={addDialog === "add-tool"}
                      />
                    ) : null}
                  </div>
                </PromptHistoryContext.Provider>
              </ConnectorsContext.Provider>
            </OpenPluginContext.Provider>
          </PlanCommandContext.Provider>
        </BtwCommandContext.Provider>
      </AgentCommandsContext.Provider>
    </CommandPrefixContext.Provider>
  );
}

/**
 * Set when a focused composer textarea unmounts, and read by the textarea that
 * mounts in the same commit. The first send in a new chat swaps the layout and
 * then the draft key, so the composer mounts again twice; this keeps the
 * user's focus. It is cleared before the next task, so a later mount never
 * takes focus.
 */
let refocusNextComposer = false;

function useKeepComposerFocus(
  textareaRef: RefObject<HTMLTextAreaElement | null>
) {
  useLayoutEffect(() => {
    const textarea = textareaRef.current;

    if (refocusNextComposer) {
      refocusNextComposer = false;
      textarea?.focus();
    }

    return () => {
      if (textarea && textarea === document.activeElement) {
        refocusNextComposer = true;
        queueMicrotask(() => {
          refocusNextComposer = false;
        });
      }
    };
  }, [textareaRef]);
}

/** Measures on each edit before paint, and when the box gets narrower. */
function useMultiLineChange(
  textareaRef: RefObject<HTMLTextAreaElement | null>,
  value: string,
  onChange?: (multiLine: boolean) => void
) {
  const empty = value === "";

  const measure = useCallback(() => {
    const height = textareaRef.current?.scrollHeight ?? 0;

    if (empty) {
      onChange?.(false);
    } else if (height > SINGLE_LINE_MAX_HEIGHT) {
      onChange?.(true);
    }
  }, [empty, onChange, textareaRef]);

  useLayoutEffect(measure, [measure, value]);

  useEffect(() => {
    if (!(onChange && textareaRef.current)) {
      return;
    }

    const observer = new ResizeObserver(measure);
    observer.observe(textareaRef.current);

    return () => observer.disconnect();
  }, [measure, onChange, textareaRef]);
}

/** What the open `/` or `@` list shows. */
function useComposerSuggestions({
  availableSkills,
  onAddCommand,
  slashRange,
  value,
}: {
  availableSkills: SkillSummary[];
  onAddCommand?: (action: ComposerAddCommandAction) => void;
  slashRange: SkillSlashRange | null;
  value: string;
}): ComposerSuggestion[] {
  const { plugins: openPlugins } = useContext(OpenPluginContext);
  const enableBtw = useContext(BtwCommandContext);
  const enablePlan = useContext(PlanCommandContext);
  const agentCommands = useContext(AgentCommandsContext);

  // The agent reads a command only at the start of the message.
  const atStart =
    slashRange !== null && !value.slice(0, slashRange.start).trim();

  const mentionOpen = slashRange !== null && value[slashRange.start] === "@";

  return useMemo(() => {
    if (!slashRange) {
      return [];
    }

    return mentionOpen
      ? filterComposerMentionSuggestions(slashRange.query)
      : filterComposerSlashSuggestions(availableSkills, slashRange.query, {
          agentCommands: atStart ? agentCommands : undefined,
          enableAddCommands: onAddCommand != null,
          enableBtw,
          enablePlan: enablePlan && atStart,
          openPlugins,
        });
  }, [
    agentCommands,
    atStart,
    availableSkills,
    enableBtw,
    enablePlan,
    mentionOpen,
    onAddCommand,
    openPlugins,
    slashRange,
  ]);
}

function ChatComposerTextarea({
  availableSkills,
  disabled,
  className,
  onAddCommand,
  onMultiLineChange,
  placeholder,
  longPasteWordThreshold,
}: {
  availableSkills: SkillSummary[];
  disabled: boolean;
  className: string;
  onAddCommand?: (action: ComposerAddCommandAction) => void;
  /** True when the text needs a second line. False only when it is empty, so the box does not jump while you edit. */
  onMultiLineChange?: (multiLine: boolean) => void;
  placeholder: string;
  longPasteWordThreshold?: number;
}) {
  const controller = usePromptInputController();
  const attachments = usePromptInputAttachments();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  useKeepComposerFocus(textareaRef);

  useMultiLineChange(
    textareaRef,
    controller.textInput.value,
    onMultiLineChange
  );

  const [slashRange, setSlashRange] = useState<SkillSlashRange | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const openPlugin = useContext(OpenPluginContext);

  const suggestions = useComposerSuggestions({
    availableSkills,
    onAddCommand,
    slashRange,
    value: controller.textInput.value,
  });

  const pickerOpen = Boolean(slashRange && !disabled && suggestions.length > 0);

  const safeActiveIndex =
    suggestions.length === 0
      ? 0
      : Math.min(activeIndex, suggestions.length - 1);

  const updateSlashRange = useCallback((value: string, cursorIndex: number) => {
    setSlashRange(
      findActiveSkillSlashRange(value, cursorIndex) ??
        findActiveSkillSlashRange(value, cursorIndex, "@")
    );
    setActiveIndex(0);
  }, []);

  const selectSuggestion = useCallback(
    (suggestion: ComposerSuggestion) => {
      const textarea = textareaRef.current;
      const value = controller.textInput.value;
      const cursorIndex = textarea?.selectionStart ?? value.length;

      const activeRange =
        slashRange ??
        findActiveSkillSlashRange(
          value,
          cursorIndex,
          suggestion.kind === "mention" ? "@" : "/"
        );

      if (!activeRange) {
        return;
      }

      if (suggestion.kind === "plugin") {
        controller.textInput.setInput(
          `${value.slice(0, activeRange.start)}${value.slice(activeRange.end)}`
        );
        setSlashRange(null);
        setActiveIndex(0);
        openPlugin.open(suggestion.plugin);

        return;
      }

      const addAction =
        suggestion.kind === "command" ? suggestion.command.action : undefined;

      if (
        onAddCommand &&
        (addAction === "add-tool" ||
          addAction === "add-mcp" ||
          addAction === "add-plugin" ||
          addAction === "add-skill")
      ) {
        controller.textInput.setInput(
          `${value.slice(0, activeRange.start)}${value.slice(activeRange.end)}`
        );
        setSlashRange(null);
        setActiveIndex(0);
        onAddCommand(addAction);

        return;
      }

      const next =
        suggestion.kind === "skill"
          ? replaceSlashRangeWithSkillInvocation(
              value,
              activeRange,
              suggestion.skill
            )
          : suggestion.kind === "mention"
            ? replaceSlashRangeWithReservedCommand(
                value,
                activeRange,
                suggestion.mention,
                "@"
              )
            : replaceSlashRangeWithReservedCommand(
                value,
                activeRange,
                suggestion.command
              );

      controller.textInput.setInput(next.value);
      setSlashRange(null);
      setActiveIndex(0);

      requestAnimationFrame(() => {
        textareaRef.current?.setSelectionRange(
          next.cursorIndex,
          next.cursorIndex
        );
        textareaRef.current?.focus();
      });
    },
    [controller.textInput, onAddCommand, openPlugin, slashRange]
  );

  const { promptHistoryRef, historyPointer, setHistoryPointer } =
    useContext(PromptHistoryContext);

  const setInput = controller.textInput.setInput;

  const commandPrefix = useCommandPrefix({ availableSkills, className });

  return (
    <div className="relative min-w-0 flex-1" style={commandPrefix.indentStyle}>
      <ChatSkillTokenOverlay
        className={commandPrefix.textClassName}
        scrollTop={scrollTop}
        value={controller.textInput.value}
      />
      {commandPrefix.prefixName ? (
        <ChatComposerCommandToken
          className={className}
          name={commandPrefix.prefixName}
          scrollTop={scrollTop}
          tokenRef={commandPrefix.measureToken}
        />
      ) : null}
      {pickerOpen ? (
        <ChatSkillPicker
          activeIndex={safeActiveIndex}
          onSelect={selectSuggestion}
          suggestions={suggestions}
        />
      ) : null}
      <PromptInputTextarea
        className={commandPrefix.textClassName}
        data-chat-composer-input
        disabled={disabled}
        longPasteWordThreshold={longPasteWordThreshold}
        onChange={(event) => {
          if (historyPointer !== null) {
            setHistoryPointer(null);
          }

          updateSlashRange(
            event.currentTarget.value,
            event.currentTarget.selectionStart
          );
        }}
        onKeyDown={(event) => {
          if (
            !disabled &&
            (event.ctrlKey || event.metaKey) &&
            event.key.toLowerCase() === "u"
          ) {
            event.preventDefault();
            openAttachmentPicker(attachments, ALL_ATTACHMENT_ACCEPT);

            return;
          }

          if (!pickerOpen) {
            if (commandPrefix.removePrefixOnKey(event)) {
              return;
            }

            if (
              event.currentTarget.selectionStart === 0 &&
              event.currentTarget.selectionEnd === 0
            ) {
              if (event.key === "ArrowUp") {
                if (promptHistoryRef.current.length === 0) {
                  return;
                }

                const nextPointer =
                  historyPointer === null
                    ? promptHistoryRef.current.length - 1
                    : Math.max(historyPointer - 1, 0);

                event.preventDefault();
                setHistoryPointer(nextPointer);
                setInput(promptHistoryRef.current[nextPointer]);
              }

              if (event.key === "ArrowDown" && historyPointer !== null) {
                event.preventDefault();

                if (historyPointer >= promptHistoryRef.current.length - 1) {
                  setHistoryPointer(null);
                  setInput("");
                } else {
                  const nextPointer = historyPointer + 1;
                  setHistoryPointer(nextPointer);
                  setInput(promptHistoryRef.current[nextPointer]);
                }
              }
            }

            return;
          }

          if (event.key === "ArrowDown") {
            event.preventDefault();
            setActiveIndex((current) =>
              suggestions.length === 0 ? 0 : (current + 1) % suggestions.length
            );

            return;
          }

          if (event.key === "ArrowUp") {
            event.preventDefault();
            setActiveIndex((current) =>
              suggestions.length === 0
                ? 0
                : (current - 1 + suggestions.length) % suggestions.length
            );

            return;
          }

          if (event.key === "Escape") {
            event.preventDefault();
            setSlashRange(null);
            setActiveIndex(0);

            return;
          }

          if (
            (event.key === "Enter" || event.key === "Tab") &&
            !event.shiftKey
          ) {
            event.preventDefault();
            const suggestion = suggestions[safeActiveIndex];

            if (suggestion) {
              selectSuggestion(suggestion);
            }
          }
        }}
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
        placeholder={placeholder}
        ref={textareaRef}
      />
    </div>
  );
}

function shortEffortLabel(effort: string, fullLabel: string): string {
  switch (effort) {
    case "high":
      return "High";
    case "low":
      return "Low";
    case "medium":
      return "Med";
    default:
      return fullLabel;
  }
}

/** The cmdk item value, which search matches against. */
function modelItemValue(
  providerLabel: string,
  model: ProviderModelOption
): string {
  return `${providerLabel} ${model.name} ${model.id}`;
}

const RECENT_MODELS_KEY = "nakama:recent-models";

// The last three models picked here, kept in this browser only.
// One selection per line, so reading back needs no parsing.
function readRecentModels(): string[] {
  try {
    return (localStorage.getItem(RECENT_MODELS_KEY) ?? "")
      .split("\n")
      .filter(Boolean);
  } catch {
    return [];
  }
}

function rememberRecentModel(value: string) {
  try {
    localStorage.setItem(
      RECENT_MODELS_KEY,
      [value, ...readRecentModels().filter((item) => item !== value)]
        .slice(0, 3)
        .join("\n")
    );
  } catch {
    // Storage can be off (private window); the picker works without it.
  }
}

const modelItemClass =
  "h-8 gap-2.5 rounded-md px-2 py-0 font-medium text-[13px]";

const modelGroupClass =
  "p-0 **:[[cmdk-group-heading]]:flex **:[[cmdk-group-heading]]:h-8 **:[[cmdk-group-heading]]:items-center **:[[cmdk-group-heading]]:py-0";

const shortcutKeyClass =
  "flex h-5 min-w-5 items-center justify-center rounded-[4px] border border-border px-1 font-mono text-[11px] text-muted-foreground leading-none tracking-normal";

/** Right side of a model row: a tick on the one in use, else its number key. */
function ModelItemEnd({
  checked,
  shortcut,
}: {
  checked: boolean;
  shortcut?: number;
}) {
  if (!(checked || shortcut)) {
    return null;
  }

  // CommandShortcut hides CommandItem's own check, so this one shows instead.
  return (
    <CommandShortcut className="flex size-5 items-center justify-center tracking-normal">
      {checked ? (
        <Tick02Icon
          aria-hidden
          className="size-3.5 text-foreground"
          strokeWidth={1.75}
        />
      ) : (
        <kbd className={shortcutKeyClass}>{shortcut}</kbd>
      )}
    </CommandShortcut>
  );
}

function RecentModelsGroup({
  busy,
  currentModelSelection,
  groups,
  onSelect,
}: {
  busy: boolean;
  currentModelSelection: string | null | undefined;
  groups: ChatComposerFullProps["providerModelGroups"];
  onSelect: (value: string) => void;
}) {
  const recent = readRecentModels().flatMap((value) => {
    for (const group of groups) {
      for (const model of group.models) {
        if (
          encodeModelSelection(
            model.providerId ?? group.providerId,
            model.id
          ) === value
        ) {
          return [{ group, model, value }];
        }
      }
    }

    return [];
  });

  // A short list needs no shortcut.
  if (recent.length === 0 || groups.flatMap((g) => g.models).length < 6) {
    return null;
  }

  return (
    <>
      <CommandGroup className={modelGroupClass} heading="Recent">
        {recent.map(({ group, model, value }) => (
          <CommandItem
            className={modelItemClass}
            data-checked={currentModelSelection === value}
            disabled={busy}
            key={`recent:${value}`}
            onSelect={() => onSelect(value)}
            value={`recent ${modelItemValue(group.providerLabel, model)}`}
          >
            <ModelLogo model={model} />
            <span className="min-w-0 flex-1 truncate">
              {model.name} · {group.providerLabel}
            </span>
            <ModelItemEnd checked={currentModelSelection === value} />
          </CommandItem>
        ))}
      </CommandGroup>
      <CommandSeparator className="my-1" />
    </>
  );
}

// Reads the settings page's last key check, if any; it never starts one.
function ProviderPickerHeading({
  label,
  providerId,
}: {
  label: string;
  providerId: string;
}) {
  const { data: check } = useQuery<CheckProviderResponse>({
    enabled: false,
    queryKey: queryKeys.providerCheck(providerId),
  });

  const warning =
    check?.status === "rejected"
      ? "Key rejected"
      : check?.status === "needs-key"
        ? "Needs a key"
        : check?.status === "unreachable"
          ? "Cannot reach"
          : null;

  return (
    <span className="flex items-center gap-2">
      {label}
      {warning ? (
        <span className="font-normal text-amber-700 dark:text-amber-300">
          {warning}
        </span>
      ) : null}
    </span>
  );
}

function resolveModelPickerState(props: ChatComposerFullProps) {
  const effortOptions = props.thinkingEffortOptions ?? THINKING_EFFORT_OPTIONS;

  const effort =
    props.thinkingEffortVisible &&
    props.thinkingEffort &&
    props.onThinkingEffortChange
      ? props.thinkingEffort
      : null;

  const fullEffortLabel = effort
    ? (effortOptions.find((option) => option.value === effort)?.label ?? effort)
    : null;

  // Under the box there is room for the full name, as on the new session screen.
  const effortLabel =
    effort && fullEffortLabel && !props.optionsBelow
      ? shortEffortLabel(effort, fullEffortLabel)
      : fullEffortLabel;

  const baseModelLabel = props.currentModelSelection
    ? (props.renderModelLabel(props.currentModelSelection) ?? "Model")
    : "Model";

  // Two providers can serve a model with the same name; say which one runs.
  const selectedGroup = props.providerModelGroups.find((group) =>
    group.models.some(
      (model) =>
        encodeModelSelection(model.providerId ?? group.providerId, model.id) ===
        props.currentModelSelection
    )
  );

  const sharedName =
    props.providerModelGroups.filter((group) =>
      group.models.some((model) => model.name === baseModelLabel)
    ).length > 1;

  const modelLabel =
    selectedGroup && sharedName
      ? `${baseModelLabel} · ${selectedGroup.providerLabel}`
      : baseModelLabel;

  return {
    effort,
    effortOptions,
    hasModels: props.providerModelGroups.some(
      (group) => group.models.length > 0
    ),
    showProfileModel:
      Boolean(props.profileModelId) &&
      !props.providerModelGroups.some((group) =>
        group.models.some((model) => model.id === props.profileModelId)
      ),
    effortLabel,
    modelLabel,
    // Under the box the picker sits at the right edge.
    popoverAlign: props.optionsBelow ? ("end" as const) : ("start" as const),
    triggerLabel: effortLabel ? `${modelLabel} · ${effortLabel}` : modelLabel,
  };
}

function ModelPickerTriggerLabel({
  below,
  effortLabel,
  modelLabel,
}: {
  below: boolean;
  effortLabel: string | null;
  modelLabel: string;
}) {
  return (
    <>
      <span className="min-w-0 truncate font-medium text-foreground">
        {modelLabel}
      </span>
      {effortLabel ? (
        <span className="shrink-0 text-muted-foreground">{effortLabel}</span>
      ) : null}
      {below ? (
        <ArrowDown01Icon
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      ) : null}
    </>
  );
}

function ChatModelEffortMenu({
  disabled,
  effort,
  onEffortChange,
  options,
}: {
  disabled?: boolean;
  effort: string;
  onEffortChange?: (effort: string) => void;
  options: Array<{ label: string; value: string }>;
}) {
  const label = options.find((option) => option.value === effort)?.label;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Thinking effort: ${label ?? effort}`}
        className={modelMenuRowClass}
        disabled={disabled}
        openOnHover
      >
        <DashboardSpeed01Icon
          aria-hidden
          className="size-4 shrink-0"
          strokeWidth={1.75}
        />
        <span className="flex-1 text-left">Effort</span>
        <span className="font-normal text-muted-foreground">
          {label ?? effort}
        </span>
        <ArrowRight01Icon
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-62"
        side="inline-end"
        sideOffset={8}
      >
        <div
          aria-hidden
          className="flex h-8 items-center px-2 font-medium text-muted-foreground text-xs"
        >
          Effort
        </div>
        {options.map((option) => (
          <DropdownMenuCheckboxItem
            checked={option.value === effort}
            className="h-8 gap-2.5 px-2 py-0 font-medium text-[13px]"
            key={option.value}
            onCheckedChange={() => onEffortChange?.(option.value)}
          >
            <span className="flex-1">{option.label}</span>
            {option.value === effort ? (
              <Tick02Icon aria-hidden className="size-3.5" strokeWidth={1.75} />
            ) : null}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const modelMenuRowClass =
  "flex h-8 w-full items-center gap-2.5 rounded-md px-2 font-medium text-[13px] text-foreground outline-hidden hover:bg-muted focus-visible:bg-muted disabled:pointer-events-none disabled:opacity-50 data-popup-open:bg-muted";

/** Shown only to users who can open the providers page. */
function ManageProvidersRow({ onClick }: { onClick: () => void }) {
  const { activeOrg, user } = useAuth();

  const canManageProviders = canOpenPage("providers", {
    isPlatformAdmin: user?.isPlatformAdmin === true,
    orgRole: activeOrg?.role,
  });

  return canManageProviders ? (
    <div className="border-border border-t p-1">
      <Link
        className={modelMenuRowClass}
        onClick={onClick}
        to={PAGE_PATHS.providers}
      >
        <SlidersHorizontalIcon
          aria-hidden
          className="size-4 shrink-0"
          strokeWidth={1.75}
        />
        Manage providers
      </Link>
    </div>
  ) : null;
}

/** A failed turn's "Switch model" button: the model picked retries the turn. */
export function RetryModelMenu({
  disabled,
  failedModel,
  groups,
  onSelect,
}: {
  disabled: boolean;
  failedModel?: string;
  groups: ChatComposerFullProps["providerModelGroups"];
  onSelect: (selection: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const commandRef = useRef<HTMLDivElement>(null);
  const shownGroups = groups.filter((group) => group.models.length > 0);
  const models = shownGroups.flatMap((group) => group.models);
  // The list scrolls at about this length.
  const showSearch = models.length > 9;
  // Two providers can serve a model with the same name.
  const nameCounts = new Map<string, number>();

  for (const { name } of models) {
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  }

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        render={
          <Button
            disabled={disabled || models.length === 0}
            type="button"
            variant="ghost"
          />
        }
      >
        Switch model
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-65 min-w-0 max-w-[92vw] overflow-hidden p-0"
        initialFocus={showSearch ? undefined : commandRef}
        side="top"
      >
        <Command
          className="rounded-lg bg-transparent p-0 outline-hidden"
          ref={commandRef}
        >
          {showSearch ? (
            <div className="border-border border-b p-1 [&_[data-slot=command-input-wrapper]]:p-0">
              <CommandInput
                aria-label="Search models"
                placeholder="Search models…"
              />
            </div>
          ) : null}
          <div className="flex h-8 shrink-0 items-center px-3 font-medium text-muted-foreground text-xs">
            Retry with
          </div>
          <CommandList className="max-h-96 p-1 pt-0">
            <CommandEmpty>No model found.</CommandEmpty>
            {shownGroups.map((group, groupIndex) => (
              <Fragment key={group.providerId}>
                {groupIndex > 0 ? <CommandSeparator className="my-1" /> : null}
                <CommandGroup className="p-0">
                  {group.models.map((model) => {
                    const value = encodeModelSelection(
                      model.providerId ?? group.providerId,
                      model.id
                    );

                    const failed = value === failedModel;

                    return (
                      <CommandItem
                        className={cn(
                          modelItemClass,
                          failed && "text-muted-foreground"
                        )}
                        key={value}
                        onSelect={() => {
                          rememberRecentModel(value);
                          setOpen(false);
                          onSelect(value);
                        }}
                        value={modelItemValue(group.providerLabel, model)}
                      >
                        <ModelLogo model={model} />
                        <span className="min-w-0 flex-1 truncate">
                          {(nameCounts.get(model.name) ?? 0) > 1
                            ? `${model.name} · ${group.providerLabel}`
                            : model.name}
                        </span>
                        {/* CommandShortcut hides CommandItem's own check. */}
                        <CommandShortcut className="tracking-normal">
                          {failed ? (
                            <span className="font-normal text-[13px] text-destructive">
                              Failed
                            </span>
                          ) : (
                            <Refresh04Icon
                              aria-hidden
                              className="size-3.5 text-foreground opacity-0 group-data-[selected=true]/command-item:opacity-100"
                            />
                          )}
                        </CommandShortcut>
                      </CommandItem>
                    );
                  })}
                </CommandGroup>
              </Fragment>
            ))}
          </CommandList>
        </Command>
        <ManageProvidersRow onClick={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

function ChatModelPicker({
  props,
  busy,
  disabled,
}: {
  props: ChatComposerFullProps;
  busy: boolean;
  disabled: boolean;
}) {
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [modelSearch, setModelSearch] = useState("");
  const [showModelSearch, setShowModelSearch] = useState(false);
  const [modelList, setModelList] = useState<HTMLDivElement | null>(null);

  const closeModelPicker = () => {
    setModelPickerOpen(false);
    setModelSearch("");
    setShowModelSearch(false);
  };

  const selectModel = (value: string) => {
    rememberRecentModel(value);
    void props.onModelChange(value);
    closeModelPicker();
  };

  const {
    effort,
    effortLabel,
    effortOptions,
    hasModels,
    modelLabel,
    showProfileModel,
    popoverAlign,
    triggerLabel,
  } = resolveModelPickerState(props);

  // Keys 1-9 pick the first nine models, in the order the list shows them.
  const numberedModels = props.providerModelGroups
    .flatMap((group) =>
      group.models.map((model) =>
        encodeModelSelection(model.providerId ?? group.providerId, model.id)
      )
    )
    .slice(0, 9);

  const selectByNumberKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = Number(event.key) - 1;

    if (
      busy ||
      modelSearch ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      !/^[1-9]$/.test(event.key) ||
      !numberedModels[index]
    ) {
      return;
    }

    event.preventDefault();
    selectModel(numberedModels[index]);
  };

  // Open on the model in use. Otherwise cmdk highlights the first item, and
  // screen readers and agents report that item as the selected model.
  const currentModelItemValue =
    showProfileModel &&
    props.profileModelId &&
    props.currentModelSelection ===
      encodeModelSelection("__unknown__", props.profileModelId)
      ? props.profileModelId
      : props.providerModelGroups.flatMap((group) =>
          group.models
            .filter(
              (model) =>
                encodeModelSelection(
                  model.providerId ?? group.providerId,
                  model.id
                ) === props.currentModelSelection
            )
            .map((model) => modelItemValue(group.providerLabel, model))
        )[0];

  useEffect(() => {
    if (!(modelPickerOpen && modelList)) {
      return;
    }

    const showSearchForOverflow = () => {
      if (modelList.scrollHeight > modelList.clientHeight + 1) {
        setShowModelSearch(true);
      }
    };

    const observer = new ResizeObserver(showSearchForOverflow);
    observer.observe(modelList);

    if (modelList.firstElementChild) {
      observer.observe(modelList.firstElementChild);
    }

    showSearchForOverflow();

    return () => observer.disconnect();
  }, [modelPickerOpen, modelList]);

  return (
    <div className="min-w-[4.5rem] shrink overflow-hidden">
      <Popover
        onOpenChange={(open) => {
          if (open) {
            setModelPickerOpen(true);
          } else {
            closeModelPicker();
          }
        }}
        open={modelPickerOpen}
      >
        <PopoverTrigger
          aria-label="Select model and effort"
          className="flex h-7 max-w-full items-center gap-1.5 overflow-hidden rounded-full px-2 text-[13px] leading-none transition-[background-color,opacity] hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 aria-expanded:bg-muted data-below:rounded-md"
          data-below={props.optionsBelow || undefined}
          disabled={disabled || !(hasModels || effort)}
          title={triggerLabel}
          type="button"
        >
          <ModelPickerTriggerLabel
            below={props.optionsBelow === true}
            effortLabel={effortLabel}
            modelLabel={modelLabel}
          />
        </PopoverTrigger>
        <PopoverContent
          align={popoverAlign}
          className="w-75 min-w-0 max-w-[92vw] overflow-hidden p-0"
        >
          <Command
            className="rounded-lg bg-transparent p-0"
            defaultValue={currentModelItemValue}
            onKeyDown={selectByNumberKey}
          >
            {showModelSearch ? (
              <div className="border-border border-b p-1 [&_[data-slot=command-input-wrapper]]:p-0">
                <CommandInput
                  aria-label="Search models"
                  autoFocus
                  onValueChange={setModelSearch}
                  placeholder="Search models…"
                  value={modelSearch}
                />
              </div>
            ) : null}
            <CommandList className="max-h-96 p-1" ref={setModelList}>
              <CommandEmpty>No model found.</CommandEmpty>
              {showProfileModel && props.profileModelId ? (
                <CommandItem
                  className={modelItemClass}
                  data-checked={
                    props.currentModelSelection ===
                    encodeModelSelection("__unknown__", props.profileModelId)
                  }
                  disabled={busy}
                  onSelect={() =>
                    selectModel(
                      encodeModelSelection("__unknown__", props.profileModelId!)
                    )
                  }
                  value={props.profileModelId}
                >
                  {props.profileModelId}
                </CommandItem>
              ) : null}
              <RecentModelsGroup
                busy={busy}
                currentModelSelection={props.currentModelSelection}
                groups={props.providerModelGroups}
                onSelect={selectModel}
              />
              {props.providerModelGroups.map((group, groupIndex) => (
                <Fragment key={group.providerId}>
                  {groupIndex > 0 ? (
                    <CommandSeparator className="my-1" />
                  ) : null}
                  <CommandGroup
                    className={modelGroupClass}
                    heading={
                      <ProviderPickerHeading
                        label={group.providerLabel}
                        providerId={group.providerId}
                      />
                    }
                  >
                    {group.models.map((model) => {
                      const providerId = model.providerId ?? group.providerId;
                      const value = encodeModelSelection(providerId, model.id);

                      return (
                        <CommandItem
                          className={modelItemClass}
                          data-checked={props.currentModelSelection === value}
                          disabled={busy}
                          key={`${providerId}:${model.id}`}
                          onSelect={() => selectModel(value)}
                          value={modelItemValue(group.providerLabel, model)}
                        >
                          <ModelLogo model={model} />
                          <span className="min-w-0 flex-1 truncate">
                            {model.name}
                          </span>
                          <ModelItemEnd
                            checked={props.currentModelSelection === value}
                            shortcut={
                              modelSearch
                                ? undefined
                                : numberedModels.indexOf(value) + 1 || undefined
                            }
                          />
                        </CommandItem>
                      );
                    })}
                  </CommandGroup>
                </Fragment>
              ))}
            </CommandList>
          </Command>
          {effort ? (
            <div className="border-border border-t p-1">
              <ChatModelEffortMenu
                disabled={props.thinkingEffortDisabled}
                effort={effort}
                onEffortChange={props.onThinkingEffortChange}
                options={effortOptions}
              />
            </div>
          ) : null}
          <ManageProvidersRow onClick={closeModelPicker} />
        </PopoverContent>
      </Popover>
    </div>
  );
}

function ChatComposerFullFooter({
  props,
  chatStatus,
  busy,
  canStop,
  disabled,
  oneRow,
  onStop,
  dictationActive,
  onDictationActiveChange,
}: {
  props: ChatComposerFullProps;
  chatStatus: ChatStatus;
  busy: boolean;
  canStop: boolean;
  disabled: boolean;
  oneRow: boolean;
  onStop?: () => void;
  dictationActive: boolean;
  onDictationActiveChange: (active: boolean) => void;
}) {
  return (
    <>
      <div
        aria-label={props.optionsBelow ? "Attachments" : "Composer options"}
        className={cn(composerToolbarClass, oneRow && "-order-1 flex-none")}
        role="toolbar"
      >
        <ChatAttachmentButton
          codeChat={props.permission !== undefined}
          disabled={disabled}
          largeIcon={props.singleLine}
        />

        {props.optionsBelow ? null : (
          <ChatComposerOptions busy={busy} disabled={disabled} props={props} />
        )}
      </div>

      <div
        aria-label="Composer actions"
        className="ml-auto flex shrink-0 items-center gap-1.5"
        role="toolbar"
      >
        {props.contextUsage ? (
          <ChatContextUsageRing
            sessionUsage={props.sessionUsage}
            usage={props.contextUsage}
          />
        ) : null}

        <ChatDictationButton
          disabled={disabled}
          onActiveChange={onDictationActiveChange}
        />

        {dictationActive && !canStop ? null : (
          <ChatComposerSubmitButton
            busy={busy}
            canStop={canStop}
            chatStatus={chatStatus}
            dictationActive={dictationActive}
            disabled={disabled}
            onStop={onStop}
          />
        )}
      </div>
    </>
  );
}

/** The bar under the box, for `optionsBelow`. The tray is gray, so the pickers need a darker hover. */
function ChatComposerOptionsBar({
  busy,
  disabled,
  props,
}: {
  busy: boolean;
  disabled: boolean;
  props?: ChatComposerFullProps;
}) {
  if (!props?.optionsBelow) {
    return null;
  }

  return (
    <div
      aria-label="Composer options"
      className="flex min-w-0 items-center gap-1 py-1 pr-2 pl-2.5 [&_[aria-expanded=true]]:bg-foreground/5 [&_[aria-haspopup]:hover]:bg-foreground/5"
      role="toolbar"
    >
      <ChatComposerOptions busy={busy} disabled={disabled} props={props} />
    </div>
  );
}

/** Shows that plan mode is on. The X turns it off, but not during a reply. */
function PlanChip({
  disabled,
  onLeave,
}: {
  disabled: boolean;
  onLeave?: () => void;
}) {
  return (
    <span className="flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-foreground/5 pr-1 pl-2 font-medium text-[13px] text-foreground">
      <CheckListIcon aria-hidden className="size-3.5" strokeWidth={1.75} />
      Plan
      <button
        aria-label="Turn off plan mode"
        className="flex size-5 items-center justify-center rounded text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
        disabled={disabled || !onLeave}
        onClick={onLeave}
        title="Turn off plan mode"
        type="button"
      >
        <Cancel01Icon aria-hidden className="size-3" />
      </button>
    </span>
  );
}

/** The model picker: in the box, or with `optionsBelow` in the bar under it, after the permission mode. */
function ChatComposerOptions({
  busy,
  disabled,
  props,
}: {
  busy: boolean;
  disabled: boolean;
  props: ChatComposerFullProps;
}) {
  const model = props.providerConfigured ? (
    <ChatModelPicker busy={busy} disabled={disabled} props={props} />
  ) : (
    <span className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-amber-500/10 px-3 font-medium text-amber-800 text-sm dark:text-amber-200">
      <WifiOff01Icon aria-hidden className="size-3.5 shrink-0" />
      Offline
    </span>
  );

  // Under the box the model sits at the right, as on the new session screen.
  return props.optionsBelow ? (
    <>
      {props.permission ? (
        <PermissionPicker className="gap-2" {...props.permission} />
      ) : null}
      {props.planMode ? (
        <PlanChip disabled={busy || disabled} onLeave={props.onLeavePlanMode} />
      ) : null}
      <div className="ml-auto flex min-w-0 justify-end">{model}</div>
    </>
  ) : (
    model
  );
}

/** Visible 32px face; ≥40px hit via pseudo. Keep transform in transition for press scale. */
const composerSubmitButtonClassName = cn(
  composerHitTargetClass,
  "size-8 shrink-0 rounded-full bg-primary text-primary-foreground shadow-none transition-[color,background-color,transform,opacity] hover:bg-primary/90 active:scale-[0.96] disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100 dark:disabled:bg-foreground/10"
);

const composerAttachmentRemoveClassName = cn(
  composerHitTargetClass,
  "absolute top-1 right-1 flex size-7 items-center justify-center rounded-full border border-border/60 bg-background/90 text-foreground shadow-sm backdrop-blur-sm transition-[color,background-color,transform,opacity] hover:bg-background active:scale-[0.96]"
);

function ChatComposerSubmitButton({
  chatStatus,
  busy,
  canStop,
  dictationActive,
  disabled,
  onStop,
}: {
  chatStatus: ChatStatus;
  busy: boolean;
  canStop: boolean;
  dictationActive: boolean;
  disabled: boolean;
  onStop?: () => void;
}) {
  const controller = usePromptInputController();
  const attachments = usePromptInputAttachments();
  const { prefix: commandPrefix } = useContext(CommandPrefixContext);

  const hasContent =
    controller.textInput.value.trim().length > 0 ||
    commandPrefix !== null ||
    attachments.files.length > 0;

  // One button at a time: Stop while the agent replies, Send once you type.
  // Dictation cannot send, so it keeps Stop.
  if (canStop && (dictationActive || !hasContent)) {
    return (
      <Button
        aria-label="Stop response"
        className={composerSubmitButtonClassName}
        disabled={disabled}
        onClick={onStop}
        size="icon-sm"
        type="button"
      >
        <StopIcon />
      </Button>
    );
  }

  return (
    <PromptInputSubmit
      aria-label={busy && hasContent ? "Queue message" : "Send message"}
      className={composerSubmitButtonClassName}
      disabled={disabled || !hasContent}
      status={chatStatus}
    >
      <ArrowUp02Icon className="size-4" />
    </PromptInputSubmit>
  );
}

function ChatAttachmentHeader({
  primarySupportsVision,
}: {
  primarySupportsVision?: boolean;
}) {
  const attachments = usePromptInputAttachments();

  if (attachments.files.length === 0) {
    return null;
  }

  const useImageAttachmentPreview = primarySupportsVision === false;

  return (
    <PromptInputHeader className="pb-0">
      <div className="flex w-full flex-wrap gap-2 border-border/60 border-b pb-3">
        {attachments.files.map((file) => {
          const filename = file.filename ?? "Document";
          const mediaType = file.mediaType ?? "";

          if (isImageFilePart(file)) {
            if (useImageAttachmentPreview) {
              return (
                <ImageAttachmentPreview
                  key={file.id}
                  onRemove={() => attachments.remove(file.id)}
                  url={file.url}
                />
              );
            }

            return (
              <div
                className="relative size-[4.5rem] shrink-0 overflow-hidden rounded-lg bg-muted outline outline-1 outline-black/10 dark:outline-white/10"
                key={file.id}
              >
                <img
                  alt={filename}
                  className="size-full object-cover"
                  src={file.url}
                />
                <button
                  aria-label={`Remove ${filename}`}
                  className={composerAttachmentRemoveClassName}
                  onClick={() => attachments.remove(file.id)}
                  type="button"
                >
                  <Cancel01Icon className="size-3.5" />
                </button>
              </div>
            );
          }

          if (isPastedTextDocument(filename, mediaType)) {
            return (
              <TextAttachmentPreview
                filename={filename}
                key={file.id}
                onRemove={() => attachments.remove(file.id)}
              />
            );
          }

          return (
            <div
              className="relative flex max-w-full shrink-0 items-center gap-2 overflow-hidden rounded-lg border border-border bg-muted px-3 py-2"
              key={file.id}
            >
              <File01Icon
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground"
              />
              <span className="truncate font-medium text-foreground text-xs">
                {filename}
              </span>
              <button
                aria-label={`Remove ${filename}`}
                className={composerAttachmentRemoveClassName}
                onClick={() => attachments.remove(file.id)}
                type="button"
              >
                <Cancel01Icon className="size-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </PromptInputHeader>
  );
}

/** Types `/` at the composer cursor through the input event, so the slash list opens as if typed. */
function typeSlashCommand(textarea: HTMLTextAreaElement) {
  const { selectionEnd, selectionStart, value } = textarea;
  const before = value.slice(0, selectionStart);
  const slash = before === "" || /\s$/.test(before) ? "/" : " /";
  const cursor = before.length + slash.length;

  const setValue = Object.getOwnPropertyDescriptor(
    window.HTMLTextAreaElement.prototype,
    "value"
  )?.set;

  setValue?.call(textarea, `${before}${slash}${value.slice(selectionEnd)}`);
  textarea.setSelectionRange(cursor, cursor);
  textarea.dispatchEvent(new window.Event("input", { bubbles: true }));
}

/** Shared by the + menu item and the Ctrl+U/Cmd+U composer shortcut. */
function openAttachmentPicker(attachments: AttachmentsContext, accept: string) {
  const input = attachments.fileInputRef.current;

  if (!input) {
    attachments.openFileDialog();

    return;
  }

  input.accept = accept;
  input.click();
}

function addFilesShortcutLabel(): string {
  return navigator.userAgent.includes("Mac") ? "⌘U" : "Ctrl U";
}

/** `codeChat`: a Code chat works in its project, so no folder, plugins or MCP servers. */
function ChatAttachmentButton({
  codeChat,
  disabled,
  largeIcon = false,
}: {
  codeChat: boolean;
  disabled: boolean;
  /** 18px instead of 16px, for the one-row box. */
  largeIcon?: boolean;
}) {
  const attachments = usePromptInputAttachments();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const focusAfterCloseRef = useRef<HTMLTextAreaElement | null>(null);

  const insertSlashCommand = () => {
    const textarea =
      triggerRef.current?.closest("form")?.querySelector("textarea") ?? null;

    if (textarea) {
      typeSlashCommand(textarea);
      focusAfterCloseRef.current = textarea;
    }
  };

  const addFolder = (picked: FileList | null) => {
    const selection = selectFolderFiles([...(picked ?? [])]);

    if (selection.ok) {
      attachments.add(selection.files);
    } else if (picked && picked.length > 0) {
      toast(selection.error);
    }
  };

  // Built on demand: a rendered input here makes the + menu close on focus-out.
  const openFolderPicker = () => {
    const input = document.createElement("input");

    input.type = "file";
    input.multiple = true;
    input.webkitdirectory = true;
    input.addEventListener("change", () => addFolder(input.files), {
      once: true,
    });
    input.click();
  };

  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              render={
                <Button
                  aria-label="Add attachment"
                  className={cn(
                    composerIconButtonClass,
                    "size-8 bg-transparent text-foreground hover:bg-muted"
                  )}
                  disabled={disabled}
                  ref={triggerRef}
                  size="icon-sm"
                  type="button"
                  variant="ghost"
                >
                  <Add01Icon className={largeIcon ? "size-4.5" : "size-4"} />
                </Button>
              }
            />
          }
        />
        <TooltipContent side="top">Add attachment</TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="start"
        className="min-w-56"
        finalFocus={() => {
          const textarea = focusAfterCloseRef.current;

          focusAfterCloseRef.current = null;

          return textarea ?? true;
        }}
      >
        <DropdownMenuItem
          disabled={disabled}
          onClick={() =>
            openAttachmentPicker(attachments, ALL_ATTACHMENT_ACCEPT)
          }
        >
          <Image01Icon aria-hidden className="size-4 text-muted-foreground" />
          <span className="whitespace-nowrap">Add files or photos</span>
          <kbd className="ml-auto whitespace-nowrap font-sans text-2xs text-muted-foreground">
            {addFilesShortcutLabel()}
          </kbd>
        </DropdownMenuItem>
        {codeChat ? null : (
          <DropdownMenuItem disabled={disabled} onClick={openFolderPicker}>
            <Folder01Icon
              aria-hidden
              className="size-4 text-muted-foreground"
            />
            Add folder
          </DropdownMenuItem>
        )}
        <DropdownMenuItem disabled={disabled} onClick={insertSlashCommand}>
          <CommandLineIcon
            aria-hidden
            className="size-4 text-muted-foreground"
          />
          Slash commands
        </DropdownMenuItem>
        {codeChat ? null : (
          <>
            <ChatPluginsSubmenu disabled={disabled} />
            <ChatConnectorsSubmenu disabled={disabled} />
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** + menu submenu: open one of the agent's plugin pages, or add a plugin. */
function ChatPluginsSubmenu({ disabled }: { disabled: boolean }) {
  const { onAdd, open, plugins } = useContext(OpenPluginContext);

  if (plugins.length === 0 && !onAdd) {
    return null;
  }

  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger disabled={disabled}>
        <PuzzleIcon aria-hidden className="size-4 text-muted-foreground" />
        Plugins
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="min-w-56">
        {onAdd ? (
          <DropdownMenuItem onClick={onAdd}>
            <Add01Icon aria-hidden className="size-4 text-muted-foreground" />
            Add plugin
          </DropdownMenuItem>
        ) : null}
        {onAdd && plugins.length > 0 ? <DropdownMenuSeparator /> : null}
        {plugins.map((plugin) => (
          <DropdownMenuItem key={plugin.pluginId} onClick={() => open(plugin)}>
            {plugin.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** + menu submenu: switch org MCP servers on or off for the chat's agent. */
function ChatConnectorsSubmenu({ disabled }: { disabled: boolean }) {
  const connectors = useContext(ConnectorsContext);

  return connectors ? (
    <ChatConnectorsSubmenuItems
      disabled={disabled}
      onAdd={connectors.onAdd}
      profileId={connectors.profileId}
    />
  ) : null;
}

function ChatConnectorsSubmenuItems({
  disabled,
  onAdd,
  profileId,
}: {
  disabled: boolean;
  onAdd: () => void;
  profileId: string;
}) {
  const navigate = useNavigate();
  const servers = useMcpServersQuery();
  const profile = useProfileQuery(profileId);
  const assign = useAssignMcpServerMutation();
  const unassign = useUnassignMcpServerMutation();

  const [pending, setPending] = useState<ReadonlyMap<string, boolean>>(
    () => new Map()
  );

  const assignedIds = new Set(
    profile.data?.mcpServers.map((server) => server.id) ?? []
  );

  const toggle = (serverId: string, on: boolean) => {
    setPending((current) => new Map(current).set(serverId, on));

    const mutation = on ? assign : unassign;

    mutation
      .mutateAsync({ profileId, serverId })
      .catch((error) => toast(formatError(error)))
      .finally(() =>
        setPending((current) => {
          const next = new Map(current);

          next.delete(serverId);

          return next;
        })
      );
  };

  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuSub>
        <DropdownMenuSubTrigger disabled={disabled}>
          <Plug01Icon aria-hidden className="size-4 text-muted-foreground" />
          MCP servers
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="min-w-56">
          <DropdownMenuItem
            onClick={() => navigate(profilePath(profileId, { section: "mcp" }))}
          >
            <Settings01Icon
              aria-hidden
              className="size-4 text-muted-foreground"
            />
            Manage MCP servers
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onAdd}>
            <Add01Icon aria-hidden className="size-4 text-muted-foreground" />
            Add MCP server
          </DropdownMenuItem>
          {servers.data && servers.data.length > 0 ? (
            <DropdownMenuSeparator />
          ) : null}
          {servers.data?.map((server) => {
            const saving = pending.has(server.id);

            const checked =
              pending.get(server.id) ?? assignedIds.has(server.id);

            return (
              <DropdownMenuCheckboxItem
                checked={checked}
                closeOnClick={false}
                disabled={saving || !profile.data}
                key={server.id}
                onCheckedChange={(next) => toggle(server.id, next)}
              >
                <span className="min-w-0 flex-1 truncate">{server.name}</span>
                {saving ? (
                  <Spinner className="size-3.5 text-muted-foreground" />
                ) : null}
                <span
                  aria-hidden
                  className={cn(
                    "relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full transition-colors",
                    checked ? "bg-primary" : "bg-muted-foreground/30"
                  )}
                >
                  <span
                    className={cn(
                      "block size-3.5 rounded-full bg-background shadow-sm transition-transform",
                      checked ? "translate-x-4" : "translate-x-0.5"
                    )}
                  />
                </span>
              </DropdownMenuCheckboxItem>
            );
          })}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    </>
  );
}

function StopIcon() {
  return (
    <span
      aria-hidden
      className="inline-block size-3 shrink-0 rounded-[3px] bg-current"
    />
  );
}
