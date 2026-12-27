import { CHATGPT_SIGN_IN_EXPIRED_CODE } from "@nakama/core/api-error";
import { Button } from "@nakama/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@nakama/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@nakama/ui/tooltip";
import { cn } from "@nakama/ui/utils";
import { useQuery } from "@tanstack/react-query";
import {
  AiBrain01Icon,
  AlertCircleIcon,
  ArrowDown01Icon,
  ArrowRight01Icon,
  ArrowRight02Icon,
  Audit02Icon,
  BookOpen01Icon,
  Brain02Icon,
  BubbleChatQuestionIcon,
  CheckListIcon,
  ComputerTerminal01Icon,
  Delete02Icon,
  FileEditIcon,
  FileExportIcon,
  FileSearchIcon,
  FlashIcon,
  Globe02Icon,
  ImageAdd01Icon,
  Mail01Icon,
  McpServerIcon,
  Plug01Icon,
  PropertySearchIcon,
  PuzzleIcon,
  Robot01Icon,
  Rotate02Icon,
  Search01Icon,
  SearchList01Icon,
  TaskEdit01Icon,
  VideoAiIcon,
} from "hugeicons-react";
import type { MouseEvent, ReactNode } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Message,
  MessageContent,
  MessageResponse,
} from "@/components/ai-elements/message";
import { CodeRunMessage } from "@/components/CodeModeRunBlock";
import {
  type AssistantTurnSegment,
  formatLocalCitations,
  groupFileSteps,
  type LocalFileCitation,
  toolGroupElapsedSeconds,
  toolGroupKey,
} from "@/components/chat/assistant-tool-group.shared";
import { SubAgentQuietLine } from "@/components/chat/sub-agent-panel";
import {
  ThinkingReasoning,
  WorkChevron,
} from "@/components/chat/ThinkingReasoning";
import thinkingStyles from "@/components/chat/ThinkingReasoning.module.css";
import { WebFetchToolRow } from "@/components/chat/WebFetchToolRow";
import { WebSearchToolRow } from "@/components/chat/WebSearchToolRow";
import { WorkflowRunToolRow } from "@/components/chat/WorkflowRunToolRow";
import { WorkspaceFilePreview } from "@/components/chat/workspace-file-preview";
import { CodingAgentCommandLogo } from "@/components/coding-agent-logos";
import { PluginSurface } from "@/components/PluginSurface";
import { ProfileAvatar } from "@/components/ProfileAvatar";
import { ProviderReconnectDialog } from "@/components/settings/provider-instance-dialogs";
import { CHATGPT_SIGN_IN } from "@/components/subscription-sign-in.shared";
import { useAuth } from "@/context/use-auth";
import { useTheme } from "@/context/use-theme";
import {
  useProvidersQuery,
  useUpdateProviderMutation,
} from "@/hooks/use-app-queries";
import { useOrgPlugins } from "@/hooks/use-plugins";
import { useRafCoalescedValue } from "@/hooks/use-raf-coalesced-value";
import { isArtifactMetaSidecarTool } from "@/lib/chat-artifacts";
import { buildNewChatPath, type ChatListItem } from "@/lib/chat-history";
import {
  formatToolActionLabel,
  formatToolCommand,
  formatToolResult,
  isSubAgentTool,
  isToolResultError,
  splitToolResultImages,
} from "@/lib/chat-stream";
import {
  isGenerateImageTool,
  shouldRenderGenerateImageToolRow,
} from "@/lib/chat-stream-image-generation";
import {
  isWebFetchTool,
  shouldRenderWebFetchToolRow,
} from "@/lib/chat-stream-web-fetch";
import {
  isWebSearchTool,
  shouldRenderWebSearchToolRow,
} from "@/lib/chat-stream-web-search";
import { isRunWorkflowTool } from "@/lib/chat-stream-workflow";
import { client, formatError } from "@/lib/client";
import { formatElapsedSeconds, workedLabel } from "@/lib/elapsed-time";
import { readString } from "@/lib/json-readers";
import {
  MCP_SERVER_PROPOSAL_EVENT,
  type McpServerProposal,
} from "@/lib/mcp-config-import";
import { groupPath, PAGE_PATHS } from "@/lib/navigation";
import { findPluginTool } from "@/lib/plugin-runtime";
import { splitStreamingMarkdown } from "@/lib/streaming-markdown-seal";

export function AssistantTurnSegmentView({
  segment,
  showThinking = true,
  modelLabel,
  profileId,
  onOpenFileCitation,
  onRetryMessage,
  onSwitchModel,
  retryDisabled = false,
}: {
  segment: AssistantTurnSegment;
  showThinking?: boolean;
  modelLabel?: string | null;
  profileId?: string | null;
  onOpenFileCitation?: (path: string) => void;
  onRetryMessage?: (message: ChatListItem) => void;
  onSwitchModel?: () => void;
  retryDisabled?: boolean;
}) {
  if (segment.kind === "work") {
    return (
      <AssistantWorkGroup
        active={segment.active ?? false}
        modelLabel={modelLabel}
        profileId={profileId}
        thinking={showThinking ? segment.thinking : undefined}
        tools={segment.tools}
      />
    );
  }

  return (
    <Message
      className="mr-0 ml-0 max-w-full items-start justify-start"
      from="assistant"
    >
      <MessageContent className="ml-0 w-full max-w-full gap-1 group-[.is-user]:ml-0">
        {showThinking && segment.thinking ? (
          <ThinkingBlock message={segment.thinking} />
        ) : null}
        <CodeRunMessage id={segment.message.id}>
          <AssistantTextContent
            message={segment.message}
            modelLabel={modelLabel}
            onOpenFileCitation={onOpenFileCitation}
            onRetry={
              segment.message.failed && onRetryMessage
                ? () => onRetryMessage(segment.message)
                : undefined
            }
            onSwitchModel={onSwitchModel}
            profileId={profileId}
            retryDisabled={retryDisabled}
          />
        </CodeRunMessage>
      </MessageContent>
    </Message>
  );
}

const PRIMARY_ACTION_CLASS =
  "h-9 rounded-[10px] bg-foreground px-3.5 text-background hover:bg-foreground/85";

function failedTurnSummary(signInExpired: boolean, canReconnect: boolean) {
  if (canReconnect) {
    return "The ChatGPT sign-in expired. Reconnect, or switch to another model.";
  }

  return signInExpired
    ? "The ChatGPT sign-in expired. Ask an admin to reconnect it, or switch to another model."
    : "Something went wrong while writing the reply. Retry, or switch to another model.";
}

/**
 * Lets a platform admin sign in to ChatGPT again from the failed turn. The
 * server allows this for platform admins only, so no one else gets the button.
 */
function ReconnectChatgptButton({
  onReconnected,
}: {
  /** Not set when a retry is not allowed now. */
  onReconnected?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const { data, isPending } = useProvidersQuery();
  const updateProvider = useUpdateProviderMutation();

  const chatgptProviders =
    data?.providers.filter((provider) => provider.type === "chatgpt") ?? [];

  const instance =
    chatgptProviders.length === 1 ? chatgptProviders[0] : undefined;

  // The error does not name its provider. With no single ChatGPT provider (or
  // a list that did not load), the admin reconnects the correct one in Settings.
  if (!(isPending || instance)) {
    return (
      <Button
        className={PRIMARY_ACTION_CLASS}
        nativeButton={false}
        render={<Link to={PAGE_PATHS.providers} />}
      >
        Reconnect ChatGPT
      </Button>
    );
  }

  return (
    <>
      <Button
        className={PRIMARY_ACTION_CLASS}
        disabled={isPending}
        onClick={() => {
          setDialogError(null);
          setOpen(true);
        }}
        type="button"
      >
        Reconnect ChatGPT
      </Button>
      {instance ? (
        <ProviderReconnectDialog
          busy={updateProvider.isPending}
          dialogError={dialogError}
          instance={instance}
          onConnected={(chatgptOAuth) => {
            updateProvider.mutate(
              { providerId: instance.id, request: { chatgptOAuth } },
              {
                onError: (error) => setDialogError(formatError(error)),
                onSuccess: () => {
                  setOpen(false);
                  onReconnected?.();
                },
              }
            );
          }}
          onOpenChange={setOpen}
          open={open}
          signIn={CHATGPT_SIGN_IN}
        />
      ) : null}
    </>
  );
}

function FailedTurnNotice({
  code,
  error,
  modelLabel,
  onRetry,
  onSwitchModel,
  retryDisabled,
}: {
  code?: string;
  error: string;
  modelLabel?: string | null;
  onRetry?: () => void;
  onSwitchModel?: () => void;
  retryDisabled: boolean;
}) {
  const [detailsOpen, setDetailsOpen] = useState(true);
  const { user } = useAuth();
  const signInExpired = code === CHATGPT_SIGN_IN_EXPIRED_CODE;
  const canReconnect = signInExpired && user?.isPlatformAdmin === true;

  return (
    <div className="flex w-full min-w-0 items-start gap-3" role="alert">
      <span className="mt-px flex size-7 shrink-0 items-center justify-center rounded-lg bg-destructive/10 text-destructive">
        <AlertCircleIcon aria-hidden className="size-4" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-col gap-1">
          <p className="font-medium text-sm">
            The reply stopped before it finished
          </p>
          <p className="text-muted-foreground text-sm leading-relaxed">
            {failedTurnSummary(signInExpired, canReconnect)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canReconnect ? (
            <ReconnectChatgptButton
              onReconnected={retryDisabled ? undefined : onRetry}
            />
          ) : null}
          {onRetry ? (
            <Button
              className={
                canReconnect
                  ? "h-9 rounded-[10px] px-3.5"
                  : PRIMARY_ACTION_CLASS
              }
              disabled={retryDisabled}
              onClick={onRetry}
              type="button"
              variant={canReconnect ? "outline" : "default"}
            >
              <Rotate02Icon aria-hidden className="size-3.5" />
              Retry
            </Button>
          ) : null}
          {onSwitchModel ? (
            <Button
              className="h-9 rounded-[10px] px-3.5"
              disabled={retryDisabled}
              onClick={onSwitchModel}
              type="button"
              variant="outline"
            >
              Switch model
            </Button>
          ) : null}
          <Button
            aria-expanded={detailsOpen}
            className="h-9 rounded-[10px] px-2.5 text-muted-foreground"
            onClick={() => setDetailsOpen((open) => !open)}
            type="button"
            variant="ghost"
          >
            Details
            <ArrowDown01Icon
              aria-hidden
              className={cn(
                "size-3.5 transition-transform",
                detailsOpen && "rotate-180"
              )}
            />
          </Button>
        </div>
        {detailsOpen ? (
          <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 rounded-xl border border-border bg-muted/40 px-3.5 py-3 text-[13px] leading-normal">
            <dt className="text-muted-foreground">Error</dt>
            <dd className="break-words font-mono">{error}</dd>
            {modelLabel ? (
              <>
                <dt className="text-muted-foreground">Model</dt>
                <dd>{modelLabel}</dd>
              </>
            ) : null}
          </dl>
        ) : null}
      </div>
    </div>
  );
}

function StreamingPlainTail({ text }: { text: string }) {
  return (
    <div
      className={cn(
        "chat-markdown size-full whitespace-pre-wrap break-words text-foreground",
        "[&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
      )}
    >
      {text || "…"}
    </div>
  );
}

function AssistantTextContent({
  message,
  modelLabel,
  profileId,
  onOpenFileCitation,
  onRetry,
  onSwitchModel,
  retryDisabled = false,
}: {
  message: ChatListItem;
  modelLabel?: string | null;
  profileId?: string | null;
  onOpenFileCitation?: (path: string) => void;
  onRetry?: () => void;
  onSwitchModel?: () => void;
  retryDisabled?: boolean;
}) {
  const { user } = useAuth();
  const streaming = Boolean(message.streaming && !message.thinkingStreaming);
  const content = useRafCoalescedValue(message.content, streaming);

  const citedProfileId =
    user?.isPlatformAdmin && onOpenFileCitation ? profileId : null;

  function openCitation(event: MouseEvent<HTMLElement>) {
    const link =
      event.target instanceof Element
        ? event.target.closest('a[href^="#file-citation?"]')
        : null;

    if (!(link && event.currentTarget.contains(link))) {
      return;
    }

    const query = new URLSearchParams(
      link.getAttribute("href")?.split("?")[1] ?? ""
    );

    const path = query.get("file");

    if (!path || query.get("profile") !== citedProfileId) {
      return;
    }

    event.preventDefault();
    onOpenFileCitation?.(path);
  }

  if (message.failed) {
    return (
      <FailedTurnNotice
        code={message.failedCode}
        error={content || "The model did not respond."}
        modelLabel={modelLabel}
        onRetry={onRetry}
        onSwitchModel={onSwitchModel}
        retryDisabled={retryDisabled}
      />
    );
  }

  // oxlint-disable react-doctor/click-events-have-key-events react-doctor/no-static-element-interactions -- Citation anchors receive native keyboard clicks; this wrapper only delegates them.
  if (!streaming) {
    const { markdown, citations } = formatLocalCitations(
      content,
      citedProfileId
    );

    return (
      <div
        className="flex w-full min-w-0 flex-col gap-0"
        onClick={openCitation}
      >
        <MessageResponse>{markdown || "…"}</MessageResponse>
        <LocalCitationFooter citations={citations} />
      </div>
    );
  }

  const { sealed, tail } = splitStreamingMarkdown(content);
  const { markdown } = formatLocalCitations(sealed, citedProfileId);

  return (
    <div className="flex w-full min-w-0 flex-col gap-0" onClick={openCitation}>
      {sealed ? (
        <MessageResponse isAnimating={false} mode="streaming">
          {markdown}
        </MessageResponse>
      ) : null}
      {tail || !sealed ? <StreamingPlainTail text={tail} /> : null}
    </div>
  );
}
// oxlint-enable react-doctor/click-events-have-key-events react-doctor/no-static-element-interactions

export function LocalCitationPreview({
  path,
  profileId,
  onClose,
}: {
  path: string;
  profileId: string;
  onClose: () => void;
}) {
  const { activeOrg } = useAuth();
  const folder = path.slice(0, path.lastIndexOf("/"));

  const { data, error } = useQuery({
    queryFn: () => client.listProfileWorkspaceFiles(profileId, folder),
    queryKey: ["citation-file", activeOrg?.id, profileId, folder],
  });

  const entry = data?.entries.find(
    (candidate) => candidate.kind === "file" && candidate.path === path
  );

  if (entry) {
    return (
      <WorkspaceFilePreview
        entry={entry}
        id={`citation:${profileId}:${path}`}
        onClose={onClose}
        profileId={profileId}
      />
    );
  }

  if (error || data) {
    return (
      <p className="text-destructive text-sm" role="alert">
        {error ? formatError(error) : "File not found."}
      </p>
    );
  }

  return null;
}

function LocalCitationFooter({
  citations,
}: {
  citations: LocalFileCitation[];
}) {
  if (citations.length === 0) {
    return null;
  }

  return (
    <div
      aria-label="Sources"
      className="mt-3 flex flex-wrap gap-1.5 border-border/60 border-t pt-2 text-xs"
    >
      {citations.map(({ href, label, number, path }) => (
        <a
          aria-label={`Open ${label} in file preview`}
          className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2 py-1 text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary"
          href={href}
          key={path}
          title={path}
        >
          <span className="font-semibold text-primary">{number}</span>
          <span className="truncate">{label}</span>
          <span className="truncate text-muted-foreground">· {path}</span>
        </a>
      ))}
    </div>
  );
}

function PluginToolRow({ message }: { message: ChatListItem }) {
  const plugins = useOrgPlugins().data ?? [];
  const match = findPluginTool(plugins, message.tool);
  const { activeOrg } = useAuth();
  const { resolvedTheme } = useTheme();
  const plugin = match?.plugin;
  const fallback = <ToolTimelineItem message={message} />;

  if (
    !(match && activeOrg && plugin?.ui) ||
    plugin.lifecycleState !== "enabled"
  ) {
    return fallback;
  }

  return (
    <PluginSurface
      fallback={fallback}
      key={`${activeOrg.id}:${plugin.pluginId}:${plugin.selectedVersion}:${plugin.revision}:${resolvedTheme}`}
      orgId={activeOrg.id}
      plugin={plugin}
      theme={resolvedTheme}
      tool={{
        action: match.action,
        input: message.toolInput,
        result: message.toolResult,
        status: message.toolStatus ?? "done",
      }}
    />
  );
}

function ToolResultImage({
  className,
  src,
}: {
  className?: string;
  src: string;
}) {
  return (
    <Dialog>
      <DialogTrigger
        aria-label="Zoom image"
        className="max-w-full cursor-zoom-in rounded-md"
      >
        <img
          alt="Tool result"
          className={cn(
            "max-w-full rounded-md border border-border",
            className
          )}
          src={src}
        />
      </DialogTrigger>
      <DialogContent
        className="data-closed:zoom-out-100 data-open:zoom-in-100 w-[min(90vw,1600px)] max-w-[calc(100vw-2rem)] bg-transparent p-0 ring-0 sm:max-w-[calc(100vw-2rem)]"
        overlayClassName="bg-black/70 supports-backdrop-filter:backdrop-blur-none"
      >
        <DialogTitle className="sr-only">Tool result image</DialogTitle>
        <img
          alt="Tool result"
          className="h-auto max-h-[calc(100dvh-4rem)] w-full rounded-lg object-contain"
          src={src}
        />
      </DialogContent>
    </Dialog>
  );
}

function AssistantWorkGroup({
  active,
  thinking,
  tools,
  modelLabel,
  profileId,
}: {
  active: boolean;
  thinking?: ChatListItem;
  tools: ChatListItem[];
  modelLabel?: string | null;
  profileId?: string | null;
}) {
  const visibleTools = tools.filter(
    (tool) =>
      !isArtifactMetaSidecarTool(tool) &&
      tool.tool !== "create_profile" &&
      tool.tool !== "create_group" &&
      tool.tool !== "propose_mcp_server"
  );

  if (visibleTools.length === 0 && !thinking && !active) {
    return null;
  }

  const images = visibleTools.flatMap((tool) =>
    toolItemImages(tool).images.map((src, index) => ({
      key: `${tool.id}-${index}`,
      src,
    }))
  );

  return (
    <>
      <OtherWorkGroup
        active={active}
        modelLabel={modelLabel}
        profileId={profileId}
        thinking={thinking}
        tools={visibleTools}
      />
      {images.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-2">
          {images.map(({ key, src }) => (
            <ToolResultImage
              className="max-h-40 object-contain"
              key={key}
              src={src}
            />
          ))}
        </div>
      ) : null}
    </>
  );
}

function OtherWorkGroup({
  active,
  thinking,
  tools,
  modelLabel,
  profileId,
}: {
  active: boolean;
  thinking?: ChatListItem;
  tools: ChatListItem[];
  modelLabel?: string | null;
  profileId?: string | null;
}) {
  const isThinkingStreaming = active && Boolean(thinking?.thinkingStreaming);

  if (!thinking) {
    return (
      <ToolOnlyWorkGroup
        isWorkActive={active}
        modelLabel={modelLabel}
        profileId={profileId}
        tools={tools}
      />
    );
  }

  return (
    <ThinkingReasoning
      activityLabel={currentStepLabel(tools, isThinkingStreaming)}
      className="w-full max-w-full"
      isThinkingStreaming={isThinkingStreaming}
      isWorkActive={active}
      startedAt={thinking.createdAt}
      text={thinking.thinking ?? ""}
      thinkingDurationMs={
        tools.length === 0 && !active ? thinking.thinkingDurationMs : undefined
      }
      toolCount={tools.length}
      toolLabel={singleToolLabel(tools)}
    >
      <ToolStepList
        modelLabel={modelLabel}
        profileId={profileId}
        quiet={!(active || thinking.thinking?.trim())}
        tools={tools}
      />
    </ThinkingReasoning>
  );
}

/** One finished tool call reads as its action, e.g. "Read report.xls". */
function singleToolLabel(tools: ChatListItem[]): ReactNode {
  const [tool] = tools;

  return tools.length === 1 && tool ? (
    <SingleToolLabel message={tool} />
  ) : undefined;
}

function SingleToolLabel({ message }: { message: ChatListItem }) {
  const label = formatToolActionLabel(
    message.tool,
    message.toolInput,
    message.toolResult
  );

  const split = label.indexOf(" ");
  const failed = toolItemFailed(message);
  const ToolIcon = toolIcon(message.tool);
  const ran = message.tool === "bash" && label.startsWith("Ran ");

  return (
    <>
      <ToolIcon
        aria-hidden
        className="mr-1.5 inline size-3.5 align-[-2px] text-muted-foreground"
      />
      <span
        className={
          failed ? "text-red-600 dark:text-red-400" : thinkingStyles.verb
        }
      >
        {split > 0 ? label.slice(0, split) : label}
      </span>
      {ran ? (
        <>
          {" "}
          <span className="font-mono text-[13px]">
            {label.slice(split + 1)}
          </span>
        </>
      ) : split > 0 ? (
        label.slice(split)
      ) : null}
    </>
  );
}

/** A plain tool row can fold into the header plus one quiet output line. */
function isQuietTool(message: ChatListItem): boolean {
  return !(
    message.tool?.startsWith("plugin_") ||
    isRunWorkflowTool(message.tool) ||
    isDedicatedTool(message) ||
    toolItemImages(message).images.length > 0
  );
}

const OUTPUT_PREVIEW_LINES = 3;

/**
 * The command is one line until the reader opens it. It stays outside the
 * button, so the reader can select it.
 */
function QuietToolCommand({ command }: { command: string }) {
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const ref = useRef<HTMLPreElement>(null);
  const canOpen = open || cut || command.includes("\n");

  useLayoutEffect(() => {
    const node = ref.current;

    // An open command wraps, so its width does not tell if one line fits.
    if (!node || open) {
      return;
    }

    const measure = () => setCut(node.scrollWidth > node.clientWidth);
    const observer = new ResizeObserver(measure);

    measure();
    observer.observe(node);

    return () => observer.disconnect();
  }, [command, open]);

  return (
    <div className="flex min-w-0 items-start gap-1.5 text-foreground">
      <pre
        className={cn(
          "min-w-0",
          open
            ? "max-h-32 overflow-auto whitespace-pre-wrap break-words"
            : "truncate"
        )}
        ref={ref}
      >
        {command}
      </pre>
      {canOpen ? (
        <button
          aria-expanded={open}
          aria-label="Toggle command"
          className="flex h-[18px] shrink-0 items-center text-muted-foreground transition-colors hover:text-foreground"
          onClick={() => setOpen((current) => !current)}
          type="button"
        >
          <ArrowDown01Icon
            aria-hidden
            className={cn(
              "size-3.5 transition-transform duration-200",
              !open && "-rotate-90"
            )}
          />
        </button>
      ) : null}
    </div>
  );
}

function QuietToolResult({
  failed,
  output,
}: {
  failed: boolean;
  output: string;
}) {
  const [open, setOpen] = useState(false);
  const lines = output.split("\n");

  // A failed step shows all of its output: the cause is often on the last line.
  const hiddenLines = failed || open ? 0 : lines.length - OUTPUT_PREVIEW_LINES;

  // One hidden line needs the same space as the link that shows it.
  const cut = hiddenLines > 1;

  return (
    <div className="flex min-w-0 flex-col">
      <pre
        className={cn(
          "max-h-32 overflow-auto whitespace-pre-wrap break-words",
          failed ? "text-red-600 dark:text-red-400" : "text-muted-foreground"
        )}
      >
        {cut ? lines.slice(0, OUTPUT_PREVIEW_LINES).join("\n") : output}
      </pre>
      {cut ? (
        <button
          className="w-fit font-sans text-muted-foreground underline decoration-border underline-offset-2 transition-colors hover:text-foreground"
          onClick={() => setOpen(true)}
          type="button"
        >
          {`+${hiddenLines} lines`}
        </button>
      ) : null}
    </div>
  );
}

function QuietToolOutput({ message }: { message: ChatListItem }) {
  const output =
    message.toolStatus === "done"
      ? formatToolResult(message.tool, toolItemImages(message).rest)
      : null;

  // The header can cut a command short, or leave a part of it out.
  const command =
    message.tool === "bash"
      ? formatToolCommand(message.tool, message.toolInput)
      : null;

  if (!(command || output)) {
    return null;
  }

  return (
    <div className="mt-0.5 ml-[6.5px] flex min-w-0 flex-col gap-1 border-border border-l pl-3 font-mono text-xs leading-[18px]">
      {command ? <QuietToolCommand command={command} /> : null}
      {output ? (
        <QuietToolResult
          failed={toolItemFailed(message, output)}
          output={output}
        />
      ) : null}
    </div>
  );
}

const PRESENT_VERBS = new Map([
  ["Deleted", "Deleting"],
  ["Edited", "Editing"],
  ["Ran", "Running"],
  ["Read", "Reading"],
  ["Searched", "Searching"],
  ["Wrote", "Writing"],
]);

/**
 * The one line a working group shows. Between two steps it keeps the last one,
 * so the line does not flicker.
 */
function currentStepLabel(
  tools: ChatListItem[],
  isThinking = false
): string | undefined {
  const step =
    tools.findLast((tool) => tool.toolStatus === "running") ??
    (isThinking ? undefined : tools.at(-1));

  return step && runningToolLabel(step);
}

/** The running step as its action, e.g. "Writing App.swift". */
function runningToolLabel(message: ChatListItem): string {
  const label = formatToolActionLabel(
    message.tool,
    message.toolInput,
    message.toolResult
  );

  const split = label.indexOf(" ");
  const present = PRESENT_VERBS.get(split > 0 ? label.slice(0, split) : "");

  return present
    ? `${present}${label.slice(split)}`
    : (toolActivityLabel(toolGroupKey(message.tool) ?? message.tool) ?? label);
}

function toolActivityLabel(tool: string | undefined): string | undefined {
  switch (tool) {
    case "web_search":
      return "Searching the web…";
    case "web_fetch":
      return "Reading webpage…";
    case "knowledge_base_search":
      return "Searching knowledge base…";
    case "search_files":
      return "Searching files…";
    case "read_file":
      return "Reading file…";
    case "bash":
      return "Running command…";
    default:
  }
}

function ToolOnlyWorkGroup({
  isWorkActive,
  tools,
  modelLabel,
  profileId,
}: {
  isWorkActive: boolean;
  tools: ChatListItem[];
  modelLabel?: string | null;
  profileId?: string | null;
}) {
  const [expanded, setExpanded] = useState(false);
  const elapsedSeconds = useWorkDuration(isWorkActive, tools);
  const done = !isWorkActive;
  const toolLabel = `${tools.length} ${tools.length === 1 ? "step" : "steps"}`;
  const [only] = tools;
  const quietOnly = done && tools.length === 1 && only && isQuietTool(only);
  const single = singleToolLabel(tools);

  return (
    <div className={cn(thinkingStyles.root, "w-full max-w-full")}>
      <button
        aria-expanded={expanded}
        aria-label="Toggle activity"
        className={cn(
          thinkingStyles.header,
          thinkingStyles.headerClickable,
          expanded && thinkingStyles.headerExpanded
        )}
        onClick={() => setExpanded((current) => !current)}
        type="button"
      >
        {done ? (
          <>
            <span className={thinkingStyles.label}>
              {single ?? (
                <span className={thinkingStyles.verb}>
                  {workedLabel(elapsedSeconds, toolLabel)}
                </span>
              )}
            </span>
            {single && elapsedSeconds !== null ? (
              <span className={thinkingStyles.duration}>
                {`· ${formatElapsedSeconds(elapsedSeconds)}`}
              </span>
            ) : null}
          </>
        ) : (
          <>
            <span className={cn(thinkingStyles.label, thinkingStyles.shimmer)}>
              {currentStepLabel(tools) ?? "Working…"}
            </span>
            <span className={thinkingStyles.duration}>
              {`· ${toolLabel}`}
              {elapsedSeconds === null
                ? null
                : ` · ${formatElapsedSeconds(elapsedSeconds)}`}
            </span>
          </>
        )}
        <WorkChevron />
      </button>

      <div
        aria-hidden={!expanded}
        className={cn(
          thinkingStyles.collapsible,
          !expanded && thinkingStyles.collapsibleCollapsed
        )}
        inert={!expanded}
      >
        <div className={thinkingStyles.inner}>
          <div
            className={cn(
              thinkingStyles.timeline,
              !quietOnly && thinkingStyles.timelineWithTools
            )}
          >
            <div className={thinkingStyles.tools}>
              <ToolStepList
                modelLabel={modelLabel}
                profileId={profileId}
                quiet={done}
                tools={tools}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function ToolStepList({
  tools,
  modelLabel,
  profileId,
  quiet = false,
}: {
  tools: ChatListItem[];
  modelLabel?: string | null;
  profileId?: string | null;
  /** The header already names the one tool, so show only its output. */
  quiet?: boolean;
}) {
  const [only] = tools;

  if (quiet && tools.length === 1 && only && isQuietTool(only)) {
    return <QuietToolOutput message={only} />;
  }

  const steps = groupFileSteps(tools);

  return steps.map((step, index) => {
    const isLast = index === steps.length - 1;

    if (step.kind === "agents") {
      return (
        <TimelineStep isLast={isLast} key={step.tools[0]?.id}>
          <SubAgentQuietLine
            modelLabel={modelLabel}
            profileId={profileId}
            tools={step.tools}
          />
        </TimelineStep>
      );
    }

    if (step.kind === "files") {
      return (
        <TimelineStep isLast={isLast} key={step.tools[0]?.id}>
          <FileGroupRow tools={step.tools} />
        </TimelineStep>
      );
    }

    return (
      <TimelineStep isLast={isLast} key={step.tool.id}>
        <ToolRow
          message={step.tool}
          modelLabel={modelLabel}
          profileId={profileId}
        />
      </TimelineStep>
    );
  });
}

function fileGroupLabel(
  tool: string | undefined,
  count: number,
  isRunning: boolean
) {
  switch (tool) {
    case "write_file":
      return `${isRunning ? "Writing" : "Wrote"} ${count} files`;
    case "edit_file":
      return `${isRunning ? "Editing" : "Edited"} ${count} files`;
    case "web_fetch":
      return `${isRunning ? "Fetching" : "Fetched"} ${count} pages`;
    case "web_search":
      return `${isRunning ? "Searching" : "Searched"} the web ${count} times`;
    case "search_files":
    case "ripgrep":
      return `${isRunning ? "Searching" : "Searched"} files ${count} times`;
    case "knowledge_base_search":
      return `${isRunning ? "Searching" : "Searched"} knowledge base ${count} times`;
    default:
      return `${isRunning ? "Reading" : "Read"} ${count} files`;
  }
}

function FileGroupRow({ tools }: { tools: ChatListItem[] }) {
  const [open, setOpen] = useState(false);
  const tool = tools[0]?.tool;

  const label = fileGroupLabel(
    toolGroupKey(tool) ?? tool,
    tools.length,
    tools.some((item) => item.toolStatus === "running")
  );

  // A failed read or write must show while the group is closed.
  const failed = tools.filter((item) => toolItemFailed(item)).length;

  return (
    <div>
      <CollapsibleTrigger
        className="pl-0"
        label={`${label}${failed ? `, ${failed} failed` : ""}`}
        labelClassName={failed ? "text-red-600 dark:text-red-400" : undefined}
        onToggle={() => setOpen((current) => !current)}
        open={open}
        tool={tool}
      />
      {open ? (
        <div className="relative z-10 mt-1 ml-[6.5px] flex flex-col gap-1 border-border border-l pl-5">
          {tools.map((item) => {
            if (shouldRenderWebSearchToolRow(item)) {
              return <WebSearchToolRow hideIcon key={item.id} message={item} />;
            }

            if (shouldRenderWebFetchToolRow(item)) {
              return <WebFetchToolRow hideIcon key={item.id} message={item} />;
            }

            return <ToolTimelineItem key={item.id} message={item} nested />;
          })}
        </div>
      ) : null}
    </div>
  );
}

function ToolRow({
  message,
  modelLabel,
  profileId,
}: {
  message: ChatListItem;
  modelLabel?: string | null;
  profileId?: string | null;
}) {
  if (message.tool?.startsWith("plugin_")) {
    return <PluginToolRow message={message} />;
  }

  if (isRunWorkflowTool(message.tool)) {
    return <WorkflowRunToolRow message={message} />;
  }

  if (isDedicatedTool(message)) {
    return (
      <DedicatedToolRow
        message={message}
        modelLabel={modelLabel}
        profileId={profileId}
      />
    );
  }

  return <ToolTimelineItem message={message} />;
}

function ThinkingBlock({ message }: { message: ChatListItem }) {
  const isThinkingStreaming = Boolean(message.thinkingStreaming);
  const isWorkActive = isThinkingStreaming;

  return (
    <ThinkingReasoning
      className="w-full max-w-full"
      isThinkingStreaming={isThinkingStreaming}
      isWorkActive={isWorkActive}
      startedAt={message.createdAt}
      text={message.thinking ?? ""}
      thinkingDurationMs={message.thinkingDurationMs}
    />
  );
}

function useWorkDuration(
  active: boolean,
  tools: ChatListItem[]
): number | null {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) {
      return;
    }

    setNow(Date.now());
    const intervalId = window.setInterval(() => setNow(Date.now()), 1000);

    return () => window.clearInterval(intervalId);
  }, [active]);

  return toolGroupElapsedSeconds(tools, now, active);
}

function isDedicatedTool(tool: ChatListItem): boolean {
  return (
    isSubAgentTool(tool.tool) ||
    shouldRenderWebSearchToolRow(tool) ||
    shouldRenderWebFetchToolRow(tool) ||
    shouldRenderGenerateImageToolRow(tool)
  );
}

function DedicatedToolRow({
  message,
  modelLabel,
  profileId,
}: {
  message: ChatListItem;
  modelLabel?: string | null;
  profileId?: string | null;
}) {
  // The image itself shows in the reply, so the activity list keeps one row.
  if (isGenerateImageTool(message.tool)) {
    return <ToolTimelineItem message={message} />;
  }

  if (isWebFetchTool(message.tool)) {
    if (shouldRenderWebFetchToolRow(message)) {
      return <WebFetchToolRow message={message} />;
    }

    return <ToolTimelineItem message={message} />;
  }

  if (isWebSearchTool(message.tool)) {
    if (shouldRenderWebSearchToolRow(message)) {
      return <WebSearchToolRow message={message} />;
    }

    return <ToolTimelineItem message={message} />;
  }

  return (
    <SubAgentQuietLine
      modelLabel={modelLabel}
      profileId={profileId}
      tools={[message]}
    />
  );
}

export function ProfileCreatedCard({
  profile,
}: {
  profile: {
    hasAvatar: boolean;
    id: string;
    isSuper: boolean;
    name: string;
    updatedAt: string;
  };
}) {
  return (
    <div className="flex w-fit max-w-full items-center gap-3 rounded-xl bg-muted/40 p-3">
      <div className="flex min-w-0 items-center gap-2.5">
        <ProfileAvatar profile={profile} size="sm" />
        <p className="truncate font-medium text-foreground text-sm">
          {profile.name}
        </p>
      </div>
      <Button
        className="min-h-10 shrink-0 rounded-lg transition-transform active:scale-[0.96]"
        nativeButton={false}
        render={<Link to={buildNewChatPath(profile.id)} />}
        size="sm"
        type="button"
        variant="outline"
      >
        Start conversation
        <ArrowRight01Icon aria-hidden className="size-4" />
      </Button>
    </div>
  );
}

export function GroupCreatedCard({
  group,
}: {
  group: { id: string; name: string };
}) {
  return (
    <div className="flex w-fit max-w-full items-center gap-3 rounded-xl bg-muted/40 p-3">
      <p className="min-w-0 truncate font-medium text-foreground text-sm">
        {group.name}
      </p>
      <Button
        className="min-h-10 shrink-0 rounded-lg transition-transform active:scale-[0.96]"
        nativeButton={false}
        render={<Link to={groupPath(group.id)} />}
        size="sm"
        type="button"
        variant="outline"
      >
        Open group
        <ArrowRight01Icon aria-hidden className="size-4" />
      </Button>
    </div>
  );
}

/** Opens the Add MCP server dialog with the proposed name and URL filled. */
export function McpConnectCard({ proposal }: { proposal: McpServerProposal }) {
  const { user } = useAuth();
  const navigate = useNavigate();

  // Only a platform admin can add a server.
  if (user?.isPlatformAdmin !== true) {
    return null;
  }

  return (
    <div className="flex w-[420px] max-w-full items-center gap-3 rounded-[14px] border border-border p-3">
      <div className="flex size-10 shrink-0 items-center justify-center rounded-[10px] bg-muted">
        <McpServerIcon aria-hidden className="size-5 text-foreground" />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="truncate font-semibold text-foreground text-sm leading-5">
          {proposal.name}
        </p>
        <p className="truncate text-[13px] text-muted-foreground leading-[18px]">
          {new URL(proposal.url).host}
        </p>
      </div>
      <Button
        className="h-11 shrink-0 gap-2 rounded-[10px] px-4 font-medium text-sm transition-transform active:scale-[0.96]"
        onClick={() => {
          const unhandled = window.dispatchEvent(
            new window.CustomEvent(MCP_SERVER_PROPOSAL_EVENT, {
              cancelable: true,
              detail: { ...proposal, type: "mcp_server_proposed" },
            })
          );

          // No composer took the event (view-only chat): open the MCP page.
          if (unhandled) {
            navigate(PAGE_PATHS.mcp);
          }
        }}
        type="button"
      >
        Connect
        <ArrowRight02Icon aria-hidden className="size-4" />
      </Button>
    </div>
  );
}

/** Old sessions keep image bytes in the result; new ones send them apart. */
function toolItemImages(message: ChatListItem) {
  if (message.toolStatus !== "done") {
    return { images: [] satisfies string[], rest: null };
  }

  const { images, rest } = splitToolResultImages(message.toolResult);

  return {
    images: [
      ...images.map((image) => `data:${image.mimeType};base64,${image.data}`),
      ...(message.toolImages ?? []).map((image) => image.url),
    ],
    rest,
  };
}

function ToolTimelineOutput({
  command,
  hasImages,
  isError,
  isRunning,
  output,
}: {
  command: string | null;
  hasImages: boolean;
  isError: boolean;
  isRunning: boolean;
  output: string | null;
}) {
  if (isRunning) {
    return (
      <p className="font-mono text-muted-foreground text-xs">
        Waiting for output…
      </p>
    );
  }

  if (output) {
    return (
      <DetailBlock
        content={output}
        label={isError ? "Error" : "Output"}
        tone={isError ? "error" : "output"}
      />
    );
  }

  if (command || hasImages) {
    return null;
  }

  return (
    <p className="font-mono text-muted-foreground text-xs">
      No output returned.
    </p>
  );
}

function ToolTimelineDetails({
  command,
  images,
  isError,
  isRunning,
  output,
  query,
}: {
  command: string | null;
  images: string[];
  isError: boolean;
  isRunning: boolean;
  output: string | null;
  query: string | null;
}) {
  return (
    <div className="mt-2 space-y-2 pl-5">
      {command ? (
        <DetailBlock content={command} label="Command" tone="command" />
      ) : null}
      {query ? (
        <DetailBlock content={query} label="Query" tone="command" />
      ) : null}
      {images.map((image) => (
        <ToolResultImage className="max-h-96" key={image} src={image} />
      ))}
      <ToolTimelineOutput
        command={command}
        hasImages={images.length > 0}
        isError={isError}
        isRunning={isRunning}
        output={output}
      />
    </div>
  );
}

function toolItemFailed(
  message: ChatListItem,
  output = message.toolStatus === "done"
    ? formatToolResult(message.tool, toolItemImages(message).rest)
    : null
): boolean {
  return (
    message.toolStatus === "done" &&
    isToolResultError(message.toolResult, output)
  );
}

/** Rows inside a file group show only the file name. */
function toolTimelineLabel(message: ChatListItem, nested: boolean): string {
  const fileName = nested
    ? readString(message.toolInput?.path)?.split("/").at(-1)
    : undefined;

  return (
    fileName ||
    formatToolActionLabel(message.tool, message.toolInput, message.toolResult)
  );
}

function ToolTimelineItem({
  message,
  nested = false,
}: {
  message: ChatListItem;
  nested?: boolean;
}) {
  const isRunning = message.toolStatus === "running";

  const command =
    message.tool === "bash"
      ? formatToolCommand(message.tool, message.toolInput)
      : null;

  const { images, rest } = toolItemImages(message);

  const output =
    message.toolStatus === "done" ? formatToolResult(message.tool, rest) : null;

  const queryValue = message.toolInput?.query;
  const query = readString(queryValue);

  const isError = toolItemFailed(message, output);

  const hasDetails = Boolean(
    isRunning || command || query || output || images.length > 0
  );

  const [detailsOpen, setDetailsOpen] = useState(false);
  // Mount details on first open, then keep them so close can animate too.
  const [detailsMounted, setDetailsMounted] = useState(false);

  function toggleDetails(next: boolean) {
    setDetailsMounted(true);
    setDetailsOpen(next);
  }

  return (
    <div>
      <div className="flex items-center gap-3">
        <CollapsibleTrigger
          className={cn("pl-0", nested && "leading-5")}
          command={command}
          disabled={!hasDetails}
          hideIcon={nested}
          label={toolTimelineLabel(message, nested)}
          labelClassName={
            isError ? "text-red-600 dark:text-red-400" : undefined
          }
          onToggle={() => {
            if (hasDetails) {
              toggleDetails(!detailsOpen);
            }
          }}
          open={detailsOpen}
          tool={message.tool}
        />
        {images[0] ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  className={cn(
                    "ml-auto shrink-0 transition-[opacity,visibility] duration-200",
                    detailsOpen && "invisible opacity-0"
                  )}
                  onClick={() => toggleDetails(true)}
                  type="button"
                >
                  <img
                    alt="Tool result"
                    className="h-8 w-12 rounded border border-border object-cover"
                    src={images[0]}
                  />
                </button>
              }
            />
            <TooltipContent
              className="max-w-none bg-transparent p-0 [&>*:last-child]:hidden"
              side="left"
            >
              <img
                alt="Tool result preview"
                className="max-h-80 w-96 max-w-[60vw] rounded-md border border-border bg-background object-contain shadow-lg"
                src={images[0]}
              />
            </TooltipContent>
          </Tooltip>
        ) : null}
      </div>
      {detailsMounted && hasDetails ? (
        <div
          className={cn(
            "grid starting:grid-rows-[0fr] starting:opacity-0 transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none",
            detailsOpen
              ? "grid-rows-[1fr] opacity-100"
              : "grid-rows-[0fr] opacity-0"
          )}
          inert={!detailsOpen}
        >
          <div className="min-h-0 overflow-hidden">
            <ToolTimelineDetails
              command={command}
              images={images}
              isError={isError}
              isRunning={isRunning}
              output={output}
              query={query}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

const TOOL_ICONS = new Map<string, typeof AiBrain01Icon>([
  ["archive-profile-memory", Brain02Icon],
  ["ask_user_question", BubbleChatQuestionIcon],
  ["bash", ComputerTerminal01Icon],
  ["composio__connect_account", Plug01Icon],
  ["composio__invoke_action", FlashIcon],
  ["composio__search_actions", SearchList01Icon],
  ["delete_file", Delete02Icon],
  ["edit_file", TaskEdit01Icon],
  ["email", Mail01Icon],
  ["generate_image", ImageAdd01Icon],
  ["generate_video", VideoAiIcon],
  ["knowledge_base_search", PropertySearchIcon],
  ["load_skill", PuzzleIcon],
  ["read_file", BookOpen01Icon],
  ["ripgrep", FileSearchIcon],
  ["save_artifact", FileExportIcon],
  ["search_files", Audit02Icon],
  ["skill_manage", PuzzleIcon],
  ["sub_agent", Robot01Icon],
  ["todo_write", CheckListIcon],
  ["update-profile-memory", Brain02Icon],
  ["update_profile_memory", Brain02Icon],
  ["web_fetch", Globe02Icon],
  ["web_search", Search01Icon],
  ["write_file", FileEditIcon],
  ["write_plan", CheckListIcon],
]);

function toolIcon(tool: string | undefined) {
  const isMcpTool =
    tool?.includes("__") &&
    !tool.startsWith("plugin_") &&
    !tool.startsWith("composio__");

  return (
    (tool ? TOOL_ICONS.get(tool) : undefined) ??
    (isMcpTool ? McpServerIcon : AiBrain01Icon)
  );
}

function CollapsibleTrigger({
  open,
  onToggle,
  label,
  labelClassName,
  disabled = false,
  className,
  command,
  hideIcon = false,
  tool,
}: {
  command?: string | null;
  hideIcon?: boolean;
  open: boolean;
  onToggle: () => void;
  label: string;
  labelClassName?: string;
  disabled?: boolean;
  className?: string;
  tool?: string;
}) {
  const ToolIcon = toolIcon(tool);

  return (
    <button
      aria-expanded={disabled ? undefined : open}
      className={cn(
        "flex w-fit min-w-0 max-w-full items-center gap-1.5 text-left text-muted-foreground text-sm transition-colors hover:text-foreground disabled:cursor-default disabled:hover:text-muted-foreground",
        className
      )}
      disabled={disabled}
      onClick={onToggle}
      type="button"
    >
      {hideIcon ? null : (
        <span
          aria-hidden="true"
          className="relative z-10 flex h-5 w-3.5 shrink-0 items-center justify-center bg-background"
        >
          <CodingAgentCommandLogo
            className="size-3.5 text-foreground"
            command={command ?? ""}
            fallback={
              <ToolIcon className="size-3.5 text-muted-foreground opacity-50" />
            }
          />
        </span>
      )}
      <span className={cn("min-w-0 truncate", labelClassName)}>{label}</span>
      {disabled ? null : (
        <ArrowDown01Icon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 transition-transform duration-200",
            !open && "-rotate-90"
          )}
        />
      )}
    </button>
  );
}

function TimelineStep({
  children,
  isLast,
}: {
  children: ReactNode;
  isLast: boolean;
}) {
  return <div className={cn(!isLast && "pb-1.5")}>{children}</div>;
}

function DetailBlock({
  label,
  content,
  tone,
}: {
  label: string;
  content: string;
  tone: "command" | "output" | "error";
}) {
  return (
    <div
      className={cn(
        "mt-2 overflow-hidden rounded-lg border bg-muted/20",
        tone === "error"
          ? "border-red-300/70 dark:border-red-900/70"
          : "border-border/70"
      )}
    >
      <div
        className={cn(
          "border-b px-3 py-1.5 font-medium text-2xs uppercase tracking-[0.08em]",
          tone === "error"
            ? "border-red-300/70 text-red-600 dark:border-red-900/70 dark:text-red-400"
            : "border-border/70 text-muted-foreground"
        )}
      >
        {label}
      </div>
      <pre
        className={cn(
          "max-h-32 overflow-auto whitespace-pre-wrap break-words px-3 py-2 font-mono text-xs leading-relaxed",
          tone === "error"
            ? "text-red-700 dark:text-red-300"
            : tone === "output"
              ? "text-emerald-700 dark:text-emerald-300"
              : "text-foreground"
        )}
      >
        {content}
      </pre>
    </div>
  );
}
