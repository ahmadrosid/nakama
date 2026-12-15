"use client";

import { cn } from "@nakama/ui/utils";
import { cjk } from "@streamdown/cjk";
import { code } from "@streamdown/code";
import type { MathPlugin } from "@streamdown/math";
import {
  type ComponentProps,
  type HTMLAttributes,
  memo,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  type Components,
  defaultUrlTransform,
  type LinkSafetyModalProps,
  Streamdown,
  type UrlTransform,
} from "streamdown";
import { ExternalLinkSafetyModal } from "@/components/ai-elements/external-link-safety-modal";
import { createLazyMermaidPlugin } from "@/components/ai-elements/lazy-mermaid-plugin";
import { MarkdownA } from "@/components/ai-elements/markdown-a";
import { useTheme } from "@/context/use-theme";
import type { UIMessage } from "@/lib/ai-ui-types";

const transformChatUrl: UrlTransform = (url, key, node) => {
  const safeUrl = defaultUrlTransform(url, key, node);

  if (!safeUrl || key !== "src" || node.tagName !== "img") {
    return safeUrl;
  }

  try {
    const resolved = new URL(safeUrl, window.location.origin);

    if (!["https:", "http:", "data:", "blob:"].includes(resolved.protocol)) {
      return "";
    }

    if (
      resolved.origin !== window.location.origin &&
      (resolved.protocol === "https:" || resolved.protocol === "http:")
    ) {
      return `/v1/chat/images/proxy?url=${encodeURIComponent(resolved.href)}`;
    }
  } catch {
    return "";
  }

  return safeUrl;
};

export type MessageProps = HTMLAttributes<HTMLDivElement> & {
  from: UIMessage["role"];
};

export const Message = ({ className, from, ...props }: MessageProps) => (
  <div
    className={cn(
      "group flex w-full max-w-[95%] flex-col gap-2",
      from === "user" ? "is-user ml-auto justify-end" : "is-assistant",
      className
    )}
    {...props}
  />
);

export type MessageContentProps = HTMLAttributes<HTMLDivElement>;

export const MessageContent = ({
  children,
  className,
  ...props
}: MessageContentProps) => (
  <div
    className={cn(
      // Avoid overflow-hidden here: it can let flex shrink message rows below
      // content height and clip bubbles.
      "is-user:dark flex w-fit min-w-0 max-w-full flex-col gap-2 break-words text-sm leading-[1.55] tracking-[0.01em]",
      "group-[.is-user]:ml-auto group-[.is-user]:rounded-lg group-[.is-user]:bg-secondary group-[.is-user]:px-4 group-[.is-user]:py-3 group-[.is-user]:text-foreground",
      "group-[.is-assistant]:text-foreground",
      className
    )}
    {...props}
  >
    {children}
  </div>
);

export type MessageResponseProps = ComponentProps<typeof Streamdown>;

const lazyMermaidPlugin = createLazyMermaidPlugin(
  () => import("@streamdown/mermaid")
);

const streamdownPlugins = { cjk, code, mermaid: lazyMermaidPlugin };

/**
 * KaTeX is about 86 KB gzip. It joins the plugin set only for a message that
 * can hold math, so a chat without formulas never pays for it.
 *
 * Inline `$x$` is on (`singleDollarTextMath`), which is how the platform writes
 * math in chat. The pair must be closed on the same line with no space just
 * inside it, so a price like `$5` and a line of `$5 and $10` stay text.
 */
const MATH_DELIMITER = /\$\$|\\\(|\\\[|\$(?!\s)[^$\n]{1,200}?(?<!\s)\$/;

function useMathPlugin(children: string | undefined): MathPlugin | null {
  const [plugin, setPlugin] = useState<MathPlugin | null>(null);
  const wantsMath = children !== undefined && MATH_DELIMITER.test(children);

  useEffect(() => {
    if (!(wantsMath && !plugin)) {
      return;
    }

    let cancelled = false;

    const load = async () => {
      try {
        const { createMathPlugin } = await import("@streamdown/math");

        if (!cancelled) {
          setPlugin(createMathPlugin({ singleDollarTextMath: true }));
        }
      } catch {
        // KaTeX is optional: without it the formula stays as source text.
      }
    };

    void load();

    return () => {
      cancelled = true;
    };
  }, [plugin, wantsMath]);

  return plugin;
}

function renderExternalLinkSafetyModal(props: LinkSafetyModalProps) {
  return <ExternalLinkSafetyModal {...props} />;
}

const linkSafety = {
  enabled: true,
  renderModal: renderExternalLinkSafetyModal,
} as const;

function mergeMarkdownComponents(userComponents?: Components): Components {
  return {
    ...userComponents,
    a: MarkdownA,
  };
}

const MessageResponseBody = memo(
  ({
    className,
    lineNumbers = false,
    controls = { code: { copy: true, download: false }, table: false },
    shikiTheme,
    linkSafety: linkSafetyOverride,
    components: userComponents,
    plugins: pluginsOverride,
    ...props
  }: MessageResponseProps) => (
    <Streamdown
      className={cn(
        "chat-markdown size-full text-foreground [&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
        className
      )}
      components={mergeMarkdownComponents(userComponents)}
      controls={controls}
      lineNumbers={lineNumbers}
      linkSafety={linkSafetyOverride ?? linkSafety}
      plugins={pluginsOverride ?? streamdownPlugins}
      shikiTheme={shikiTheme}
      urlTransform={transformChatUrl}
      {...props}
    />
  ),
  messageResponseBodyPropsEqual
);

function messageResponseBodyPropsEqual(
  prevProps: MessageResponseProps,
  nextProps: MessageResponseProps
): boolean {
  return (
    prevProps.children === nextProps.children &&
    prevProps.isAnimating === nextProps.isAnimating &&
    prevProps.shikiTheme === nextProps.shikiTheme &&
    prevProps.linkSafety === nextProps.linkSafety &&
    prevProps.components === nextProps.components &&
    prevProps.plugins === nextProps.plugins
  );
}

MessageResponseBody.displayName = "MessageResponseBody";

export function MessageResponse(props: MessageResponseProps) {
  const { resolvedTheme } = useTheme();
  const mathPlugin = useMathPlugin(props.children);

  const plugins = useMemo(() => {
    if (props.plugins) {
      return props.plugins;
    }

    return mathPlugin
      ? { ...streamdownPlugins, math: mathPlugin }
      : streamdownPlugins;
  }, [mathPlugin, props.plugins]);

  const shikiTheme =
    props.shikiTheme ??
    (resolvedTheme === "dark"
      ? (["github-dark", "github-dark"] as const)
      : (["github-light", "github-light"] as const));

  return (
    <MessageResponseBody {...props} plugins={plugins} shikiTheme={shikiTheme} />
  );
}
