import type {
  CodePullRequestComment,
  CodePullRequestThread,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { Textarea } from "@nakama/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@nakama/ui/tooltip";
import { cn } from "@nakama/ui/utils";
import {
  useMutation,
  useMutationState,
  useQueryClient,
} from "@tanstack/react-query";
import { CheckmarkCircle02Icon } from "hugeicons-react";
import {
  createContext,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  useContext,
  useState,
  useSyncExternalStore,
} from "react";
import { MessageResponse } from "@/components/ai-elements/message";
import { formatSessionRelativeTime } from "@/lib/chat-history";
import { formatError } from "@/lib/client";
import { isMacPlatform, isPrimaryKey } from "@/lib/code-mode";
import { queryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";
import type { Act } from "@/pages/CodePullRequestActions";

const TEXT_MAX_LENGTH = 65_536;

export function requireReady(
  path: string,
  number: number,
  status: string,
  failure: string
) {
  if (status === "ready") {
    return;
  }

  void queryClient.invalidateQueries({
    queryKey: queryKeys.codePullRequest(path, number),
  });

  throw new Error(failure);
}

export function sendKeys() {
  return isMacPlatform() ? ["⌘", "Enter"] : ["Ctrl", "Enter"];
}

export function sendShortcut() {
  return isMacPlatform() ? "Meta+Enter" : "Control+Enter";
}

export function onFormKeys(onCancel?: () => void) {
  return (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing) {
      return;
    }

    if (event.key === "Enter" && isPrimaryKey(event.nativeEvent)) {
      event.preventDefault();
      event.currentTarget.closest("form")?.requestSubmit();
    } else if (event.key === "Escape" && onCancel) {
      event.preventDefault();
      onCancel();
    }
  };
}

export function KeyTip({
  children,
  keys,
}: {
  children: ReactElement;
  keys: string[];
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent side="top" sideOffset={6}>
        <kbd className="font-sans">{keys.join(" ")}</kbd>
      </TooltipContent>
    </Tooltip>
  );
}

interface Kept {
  emit: () => void;
  flags: Map<string, boolean>;
  lines: Map<string, string[]>;
  scope: string;
  subscribe: (listener: () => void) => () => void;
  texts: Map<string, string>;
}

const KeptContext = createContext<Kept | null>(null);

const NO_LINES: string[] = [];

const subscribeNowhere = () => () => undefined;

export function KeptProvider({
  children,
  scope,
}: {
  children: ReactNode;
  scope: string;
}) {
  const [kept] = useState<Kept>(() => {
    const listeners = new Set<() => void>();

    return {
      emit: () => {
        for (const listener of listeners) {
          listener();
        }
      },
      flags: new Map(),
      lines: new Map(),
      scope,
      subscribe: (listener) => {
        listeners.add(listener);

        return () => listeners.delete(listener);
      },
      texts: new Map(),
    };
  });

  return <KeptContext value={kept}>{children}</KeptContext>;
}

function useKeptIn<T>(
  pick: (kept: Kept) => Map<string, T>,
  key: string | undefined,
  initial: T
) {
  const kept = useContext(KeptContext);
  const [local, setLocal] = useState(initial);
  const store = kept && key !== undefined ? pick(kept) : null;

  const value = useSyncExternalStore(kept?.subscribe ?? subscribeNowhere, () =>
    store && key !== undefined ? (store.get(key) ?? initial) : local
  );

  function set(next: T) {
    if (!(kept && store && key !== undefined)) {
      setLocal(next);

      return;
    }

    if (Object.is(next, initial)) {
      store.delete(key);
    } else {
      store.set(key, next);
    }

    kept.emit();
  }

  return [value, set] as const;
}

export function useKeptText(key: string) {
  return useKeptIn((kept) => kept.texts, key, "");
}

export function useKeptFlag(key: string, initial: boolean) {
  return useKeptIn((kept) => kept.flags, key, initial);
}

export function useKeptLines(key: string) {
  const kept = useContext(KeptContext);
  const [local, setLocal] = useState(NO_LINES);

  const lines = useSyncExternalStore(kept?.subscribe ?? subscribeNowhere, () =>
    kept ? (kept.lines.get(key) ?? NO_LINES) : local
  );

  function update(change: (lines: string[]) => string[]) {
    if (!kept) {
      setLocal(change);

      return;
    }

    const next = change(kept.lines.get(key) ?? NO_LINES);

    if (next.length > 0) {
      kept.lines.set(key, next);
    } else {
      kept.lines.delete(key);
    }

    kept.emit();
  }

  return [lines, update] as const;
}

export function Avatar({
  className,
  name,
  team = false,
}: {
  className?: string;
  name: string;
  team?: boolean;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "relative inline-flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-full border bg-muted font-semibold text-[11px] text-muted-foreground uppercase",
        className
      )}
    >
      {name.slice(0, 1)}
      {team ? null : (
        <img
          alt=""
          className="absolute inset-0 size-full bg-muted object-cover"
          height={24}
          loading="lazy"
          onError={(event) => {
            event.currentTarget.hidden = true;
          }}
          referrerPolicy="no-referrer"
          src={`https://avatars.githubusercontent.com/${encodeURIComponent(name)}?size=48`}
          width={24}
        />
      )}
    </span>
  );
}

export function GithubLink({
  children,
  href,
}: {
  children: ReactNode;
  href: string;
}) {
  return (
    <a
      className="inline-block text-muted-foreground text-sm underline underline-offset-2"
      href={href}
      rel="noopener noreferrer"
      target="_blank"
    >
      {children}
    </a>
  );
}

export function Markdown({ children }: { children: string }) {
  return (
    <MessageResponse className="[&_:is(ol,ul)]:list-outside">
      {children}
    </MessageResponse>
  );
}

export function Bubble({
  children,
  comment,
  note,
  small = false,
}: {
  children?: ReactNode;
  comment: CodePullRequestComment;
  note?: ReactNode;
  small?: boolean;
}) {
  return (
    <article
      className={cn(
        "grid",
        small
          ? "grid-cols-[1.25rem_minmax(0,1fr)] gap-2"
          : "grid-cols-[1.5rem_minmax(0,1fr)] gap-2.5"
      )}
    >
      <Avatar
        className={small ? "mt-0.5 size-5 text-[10px]" : undefined}
        name={comment.author}
      />
      <div className="min-w-0">
        <header className="flex min-h-6 flex-wrap items-center gap-x-2 text-muted-foreground text-sm">
          <span className="truncate font-semibold text-foreground">
            {comment.author}
          </span>
          {note}
          <time
            dateTime={comment.createdAt}
            title={new Date(comment.createdAt).toLocaleString()}
          >
            {formatSessionRelativeTime(comment.createdAt)}
          </time>
          {comment.isPending ? (
            <span className="rounded-full border border-amber-600/50 px-2 text-amber-700 text-xs dark:text-amber-400">
              Pending
            </span>
          ) : null}
        </header>
        {children}
        {comment.body.trim() ? (
          <div className="mt-1 w-fit max-w-full rounded-2xl rounded-tl-sm bg-muted px-3.5 py-2">
            <Markdown>{comment.body}</Markdown>
            {comment.cut ? (
              <GithubLink href={comment.url}>Read all on GitHub</GithubLink>
            ) : null}
          </div>
        ) : null}
      </div>
    </article>
  );
}

const BRANCH =
  "relative pt-3 pl-8.5 before:absolute before:top-0 before:left-[11px] before:h-[25px] before:w-[17px] before:rounded-bl-[10px] before:border-[color-mix(in_srgb,var(--foreground)_20%,var(--background))] before:border-b-2 before:border-l-2 after:absolute after:inset-y-0 after:left-[11px] after:border-[color-mix(in_srgb,var(--foreground)_20%,var(--background))] after:border-l-2 last:after:hidden";

export function Thread({
  act,
  canComment,
  children,
  note,
  thread,
}: {
  act: Act;
  canComment: boolean;
  children?: ReactNode;
  note?: ReactNode;
  thread: CodePullRequestThread;
}) {
  const { canReply, canResolve, comments, hiddenComments, id } = thread;

  const [root, ...replies] = comments;

  const reply = useKeptFlag(`reply:${id}`, false);

  const [replying] = reply;

  const showReply = canComment && canReply;

  const isConnected = replying || replies.length > 0 || hiddenComments > 0;

  return (
    <div>
      {root ? (
        <div
          className={cn(
            isConnected &&
              "relative after:absolute after:top-7 after:bottom-0 after:left-[11px] after:border-[color-mix(in_srgb,var(--foreground)_20%,var(--background))] after:border-l-2"
          )}
        >
          <Bubble comment={root} note={note}>
            {children}
          </Bubble>
        </div>
      ) : null}
      <ul>
        {hiddenComments > 0 && root ? (
          <li className={BRANCH}>
            <GithubLink href={root.url}>
              {hiddenComments} more on GitHub
            </GithubLink>
          </li>
        ) : null}
        {replies.map((comment) => (
          <li className={BRANCH} key={comment.id}>
            <Bubble comment={comment} small />
          </li>
        ))}
        {showReply || canResolve ? (
          <ThreadActions
            act={act}
            canResolve={canResolve}
            isConnected={isConnected}
            reply={reply}
            showReply={showReply}
            thread={thread}
          />
        ) : null}
      </ul>
    </div>
  );
}

function ThreadActions({
  act,
  canResolve,
  isConnected,
  reply: [replying, setReplying],
  showReply,
  thread: { id, isResolved },
}: {
  act: Act;
  canResolve: boolean;
  isConnected: boolean;
  reply: ReturnType<typeof useKeptFlag>;
  showReply: boolean;
  thread: CodePullRequestThread;
}) {
  // oxlint-disable-next-line react-doctor/query-mutation-missing-invalidation -- act() reloads the pull request after every write.
  const resolve = useMutation({
    mutationFn: () => act({ action: "resolve", on: !isResolved, threadId: id }),
  });

  return (
    <li className={isConnected ? BRANCH : "pt-2 pl-6.5"} key="actions">
      {replying ? (
        <TextForm
          keep={`reply:${id}`}
          label="Reply"
          onCancel={() => setReplying(false)}
          onSend={async (body) => {
            await act({ action: "reply", body, threadId: id });
            setReplying(false);
          }}
          submitLabel="Reply"
        />
      ) : (
        <div className="flex gap-1">
          {showReply ? (
            <Button
              disabled={resolve.isPending}
              onClick={() => setReplying(true)}
              size="xs"
              type="button"
              variant="ghost"
            >
              Reply
            </Button>
          ) : null}
          {canResolve ? (
            <Button
              disabled={resolve.isPending}
              onClick={() => resolve.mutate()}
              size="xs"
              type="button"
              variant="ghost"
            >
              {isResolved ? "Unresolve thread" : "Resolve thread"}
            </Button>
          ) : null}
        </div>
      )}
      {resolve.isError ? (
        <p className="mt-2 text-destructive text-sm" role="alert">
          {formatError(resolve.error)}
        </p>
      ) : null}
    </li>
  );
}

export function ThreadBadge({ state }: { state: "outdated" | "resolved" }) {
  return state === "resolved" ? (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-600/10 px-2 py-0.5 font-medium text-emerald-700 text-xs dark:text-emerald-400">
      <CheckmarkCircle02Icon aria-hidden className="size-3.5" />
      Resolved
    </span>
  ) : (
    <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 font-medium text-muted-foreground text-xs">
      Outdated
    </span>
  );
}

export function TextForm({
  className,
  initial = "",
  keep,
  label,
  onCancel,
  onSend,
  optional = false,
  showLabel = false,
  submitLabel,
}: {
  className?: string;
  initial?: string;
  keep?: string;
  label: string;
  onCancel: () => void;
  onSend: (text: string) => Promise<void>;
  optional?: boolean;
  showLabel?: boolean;
  submitLabel: string;
}) {
  const [text, setText] = useKeptIn((kept) => kept.texts, keep, initial);
  const queryClient = useQueryClient();

  const sendKey = [
    "codePullRequestSend",
    useContext(KeptContext)?.scope ?? null,
    keep ?? null,
  ];

  // oxlint-disable-next-line react-doctor/query-mutation-missing-invalidation -- act() reloads the pull request after every write.
  const send = useMutation({
    mutationFn: onSend,
    mutationKey: keep === undefined ? undefined : sendKey,
    onSuccess: () => setText(initial),
  });

  const last = useMutationState({
    filters: { exact: true, mutationKey: sendKey },
    select: (mutation) => mutation.state,
  }).at(-1);

  const pending = send.isPending || last?.status === "pending";
  const failure = send.error ?? (last?.status === "error" ? last.error : null);
  const disabled = pending || text === initial || !(optional || text.trim());

  const cancel = () => {
    setText(initial);
    send.reset();

    for (const mutation of queryClient
      .getMutationCache()
      .findAll({ exact: true, mutationKey: sendKey, status: "error" })) {
      queryClient.getMutationCache().remove(mutation);
    }

    onCancel();
  };

  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();

        if (!disabled) {
          send.mutate(text);
        }
      }}
    >
      {showLabel ? <p className="font-medium text-sm">{label}</p> : null}
      <Textarea
        aria-label={label}
        autoFocus
        className={cn("min-h-16", className)}
        disabled={pending}
        maxLength={TEXT_MAX_LENGTH}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onFormKeys(pending ? undefined : cancel)}
        value={text}
      />
      {failure ? (
        <p className="text-destructive text-sm" role="alert">
          {formatError(failure)}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <KeyTip keys={["Esc"]}>
          <Button
            aria-keyshortcuts="Escape"
            disabled={pending}
            onClick={cancel}
            size="sm"
            type="button"
            variant="ghost"
          >
            Cancel
          </Button>
        </KeyTip>
        <KeyTip keys={sendKeys()}>
          <Button
            aria-keyshortcuts={sendShortcut()}
            disabled={disabled}
            size="sm"
            type="submit"
          >
            {submitLabel}
          </Button>
        </KeyTip>
      </div>
    </form>
  );
}
