"use client";

import { cn } from "@nakama/ui/utils";
import {
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useContext,
  useState,
} from "react";
import { Link, useNavigate } from "react-router-dom";
import { type LinkSafetyModalProps, StreamdownContext } from "streamdown";
import { ExternalLinkSafetyModal } from "@/components/ai-elements/external-link-safety-modal";
import { YoutubeEmbed } from "@/components/ai-elements/youtube-embed";
import { AuthContext } from "@/context/auth-context-shared";
import {
  ADD_MCP_LINK_EVENT,
  ADD_MCP_LINK_PREFIX,
  parseAddMcpLink,
} from "@/lib/mcp-config-import";
import {
  canOpenPage,
  inAppLinkPath,
  PAGE_PATHS,
  pageIdFromPath,
} from "@/lib/navigation";
import { parseYoutubeVideoId } from "@/lib/youtube-url";

const LINK_BUTTON_CLASS =
  "wrap-anywhere appearance-none text-left font-medium text-primary underline";

type MarkdownAProps = ComponentProps<"a"> & {
  node?: unknown;
};

/** Streamdown `a` override: embed YouTube URLs, open the Add MCP server dialog, route Nakama pages in-app, keep link-safety for everything else. */
export function MarkdownA({
  href,
  children,
  className,
  node: _node,
  ...rest
}: MarkdownAProps) {
  const auth = useContext(AuthContext);
  const videoId = href ? parseYoutubeVideoId(href) : null;

  if (videoId) {
    return <YoutubeEmbed videoId={videoId} />;
  }

  if (href?.startsWith("#file-citation?")) {
    const query = new URLSearchParams(href.slice(href.indexOf("?") + 1));
    const citation = query.get("citation");

    if (citation && /^\d+$/.test(citation)) {
      const path = query.get("file") ?? "file";

      return (
        <sup className="relative -top-0.5 ml-0.5 inline-flex align-baseline">
          <a
            {...rest}
            aria-label={`Open citation ${citation}: ${path} in file preview`}
            className={cn(
              "inline-flex min-w-4 items-center justify-center rounded border border-primary/20 bg-primary/10 px-1 font-semibold text-[10px] text-primary leading-4 no-underline hover:bg-primary/20 focus-visible:outline-2 focus-visible:outline-primary",
              className
            )}
            href={href}
            title={path}
          >
            {children}
          </a>
        </sup>
      );
    }
  }

  if (href?.startsWith(ADD_MCP_LINK_PREFIX)) {
    return (
      <AddMcpLink className={className} href={href}>
        {children}
      </AddMcpLink>
    );
  }

  const appPath = href ? inAppLinkPath(href, window.location.origin) : null;

  if (appPath) {
    const pageId = pageIdFromPath(new URL(appPath, "http://app").pathname);

    const allowed =
      pageId !== null &&
      auth !== null &&
      canOpenPage(pageId, {
        isPlatformAdmin: auth.user?.isPlatformAdmin === true,
        orgRole: auth.activeOrg?.role,
      });

    // A link the user cannot open would only bounce to /chat.
    if (!allowed) {
      return <span className={className}>{children}</span>;
    }

    return (
      <Link
        {...rest}
        className={cn(
          "wrap-anywhere font-medium text-primary underline",
          className
        )}
        data-streamdown="link"
        // Streamdown sets target="_blank"; in-app pages open in this tab.
        rel={undefined}
        target={undefined}
        to={appPath}
      >
        {children}
      </Link>
    );
  }

  return (
    <SafeMarkdownLink className={className} href={href} {...rest}>
      {children}
    </SafeMarkdownLink>
  );
}

/** Opens the Add MCP server dialog with the link's name and URL filled. */
function AddMcpLink({
  children,
  className,
  href,
}: {
  children: ReactNode;
  className?: string;
  href: string;
}) {
  const auth = useContext(AuthContext);
  const navigate = useNavigate();

  const canAdd = canOpenPage("mcp", {
    isPlatformAdmin: auth?.user?.isPlatformAdmin === true,
    orgRole: auth?.activeOrg?.role,
  });

  // Only someone who can open the MCP page gets the button, and only for a valid link.
  if (!(canAdd && parseAddMcpLink(href))) {
    return <span className={className}>{children}</span>;
  }

  return (
    <button
      className={cn(LINK_BUTTON_CLASS, className)}
      data-streamdown="link"
      onClick={() => {
        const unhandled = window.dispatchEvent(
          new window.CustomEvent(ADD_MCP_LINK_EVENT, {
            cancelable: true,
            detail: href,
          })
        );

        // No composer took the link (group chat, preview, view-only chat).
        if (unhandled) {
          navigate(PAGE_PATHS.mcp);
        }
      }}
      type="button"
    >
      {children}
    </button>
  );
}

function SafeMarkdownLink({
  href,
  children,
  className,
  ...rest
}: Omit<MarkdownAProps, "node">) {
  const { linkSafety } = useContext(StreamdownContext);
  const [open, setOpen] = useState(false);
  const incomplete = href === "streamdown:incomplete-link";

  const onClick = useCallback(
    async (event: MouseEvent<HTMLButtonElement>) => {
      if (!(linkSafety?.enabled && href) || incomplete) {
        return;
      }

      event.preventDefault();

      if (linkSafety.onLinkCheck && (await linkSafety.onLinkCheck(href))) {
        window.open(href, "_blank", "noopener,noreferrer");

        return;
      }

      setOpen(true);
    },
    [href, incomplete, linkSafety]
  );

  const onConfirm = useCallback(() => {
    if (href) {
      window.open(href, "_blank", "noopener,noreferrer");
    }
  }, [href]);

  const onClose = useCallback(() => {
    setOpen(false);
  }, []);

  if (linkSafety?.enabled && href) {
    const modalProps: LinkSafetyModalProps = {
      isOpen: open,
      onClose,
      onConfirm,
      url: href,
    };

    return (
      <>
        <button
          className={cn(LINK_BUTTON_CLASS, className)}
          data-incomplete={incomplete || undefined}
          data-streamdown="link"
          onClick={onClick}
          type="button"
        >
          {children}
        </button>
        {renderLinkSafetyModal(linkSafety.renderModal, modalProps)}
      </>
    );
  }

  return (
    <a
      className={cn(
        "wrap-anywhere font-medium text-primary underline",
        className
      )}
      data-incomplete={incomplete || undefined}
      data-streamdown="link"
      href={href}
      rel="noopener noreferrer"
      target="_blank"
      {...rest}
    >
      {children}
    </a>
  );
}

function renderLinkSafetyModal(
  renderModal: ((props: LinkSafetyModalProps) => ReactNode) | undefined,
  props: LinkSafetyModalProps
): ReactNode {
  if (renderModal) {
    return renderModal(props);
  }

  return <ExternalLinkSafetyModal {...props} />;
}
