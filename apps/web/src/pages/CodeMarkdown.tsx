import { Tooltip, TooltipContent, TooltipTrigger } from "@nakama/ui/tooltip";
import { cn } from "@nakama/ui/utils";
import {
  Alert02Icon,
  AlertCircleIcon,
  BubbleChatNotificationIcon,
  Idea01Icon,
  InformationCircleIcon,
  LinkSquare02Icon,
} from "hugeicons-react";
import { type ReactNode, useContext } from "react";
import { Link } from "react-router-dom";
import { defaultRehypePlugins, defaultRemarkPlugins } from "streamdown";
import { MessageResponse } from "@/components/ai-elements/message";
import { githubLines, githubTokens } from "@/lib/github-markdown";
import { PAGE_PATHS } from "@/lib/navigation";
import {
  PreviewContext,
  RepositoryContext,
  useEmojis,
} from "@/pages/code-pull-request.shared";

const TOKEN_LINK =
  "font-medium text-primary underline-offset-2 hover:underline";

function Emoji({ children, name }: { children?: ReactNode; name?: string }) {
  const { data } = useEmojis();

  return data?.emojis.find((emoji) => emoji.name === name)?.emoji ?? children;
}

function GithubTokenLink({
  children,
  className,
  path,
}: {
  children: ReactNode;
  className: string;
  path: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <a
            className={className}
            href={`https://github.com/${path}`}
            rel="noopener noreferrer"
            target="_blank"
          >
            {children}
          </a>
        }
      />
      <TooltipContent>
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 break-all">github.com/{path}</span>
          <LinkSquare02Icon aria-hidden className="size-3.5 shrink-0" />
        </span>
      </TooltipContent>
    </Tooltip>
  );
}

function Mention({
  children,
  login = "",
}: {
  children?: ReactNode;
  login?: string;
}) {
  return (
    <GithubTokenLink
      className="font-semibold text-foreground underline-offset-2 hover:underline"
      path={login}
    >
      {children}
    </GithubTokenLink>
  );
}

function Reference({
  children,
  number,
  repository,
}: {
  children?: ReactNode;
  number?: string;
  repository?: string;
}) {
  const current = useContext(RepositoryContext);
  const preview = useContext(PreviewContext);
  const target = repository ?? current;
  const same = target?.toLowerCase() === current?.toLowerCase();
  const label = same && repository ? `#${number}` : children;

  if (target && (preview || !same)) {
    return (
      <GithubTokenLink
        className={TOKEN_LINK}
        path={`${target}/issues/${number}`}
      >
        {label}
      </GithubTokenLink>
    );
  }

  return (
    <Link className={TOKEN_LINK} to={`${PAGE_PATHS.issues}/${number}`}>
      {label}
    </Link>
  );
}

const ALERTS = {
  caution: {
    className:
      "border-red-500 [&>p:first-child]:text-red-600 dark:[&>p:first-child]:text-red-400",
    icon: AlertCircleIcon,
    label: "Caution",
  },
  important: {
    className:
      "border-violet-500 [&>p:first-child]:text-violet-600 dark:[&>p:first-child]:text-violet-400",
    icon: BubbleChatNotificationIcon,
    label: "Important",
  },
  note: {
    className:
      "border-blue-500 [&>p:first-child]:text-blue-600 dark:[&>p:first-child]:text-blue-400",
    icon: InformationCircleIcon,
    label: "Note",
  },
  tip: {
    className:
      "border-emerald-500 [&>p:first-child]:text-emerald-600 dark:[&>p:first-child]:text-emerald-400",
    icon: Idea01Icon,
    label: "Tip",
  },
  warning: {
    className:
      "border-amber-500 [&>p:first-child]:text-amber-600 dark:[&>p:first-child]:text-amber-400",
    icon: Alert02Icon,
    label: "Warning",
  },
};

function Alert({
  children,
  kind = "note",
}: {
  children?: ReactNode;
  kind?: keyof typeof ALERTS;
}) {
  const { className, icon: Icon, label } = ALERTS[kind];

  return (
    <div className={cn("my-4 space-y-2 border-l-4 py-1 pl-4", className)}>
      <p className="flex items-center gap-2 font-medium">
        <Icon aria-hidden className="size-4" />
        {label}
      </p>
      {children}
    </div>
  );
}

const GITHUB_COMPONENTS = {
  "gh-alert": Alert,
  "gh-emoji": Emoji,
  "gh-mention": Mention,
  "gh-reference": Reference,
};

const GITHUB_REMARK = [...Object.values(defaultRemarkPlugins), githubLines];

const GITHUB_REHYPE = [...Object.values(defaultRehypePlugins), githubTokens];

export function Markdown({ children }: { children: string }) {
  return (
    <MessageResponse
      className="[&_:is(ol,ul)]:list-outside"
      components={GITHUB_COMPONENTS}
      mode="static"
      rehypePlugins={GITHUB_REHYPE}
      remarkPlugins={GITHUB_REMARK}
    >
      {children}
    </MessageResponse>
  );
}
