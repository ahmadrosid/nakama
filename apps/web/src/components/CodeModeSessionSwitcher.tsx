import type { SessionSummary } from "@nakama/core/contract";
import { cn } from "@nakama/ui/utils";
import { useQuery } from "@tanstack/react-query";
import { ArrowTurnBackwardIcon, SourceCodeIcon } from "hugeicons-react";
import { useEffect, useEffectEvent, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import { buildChatPath } from "@/lib/chat-history";
import { client } from "@/lib/client";
import { isPrimaryKey } from "@/lib/code-mode";
import { PAGE_PATHS } from "@/lib/navigation";
import { queryKeys } from "@/lib/query-keys";

export function codeSessionTitle(session: SessionSummary) {
  return session.title || session.preview || "New session";
}

function isSwitchKey(event: KeyboardEvent) {
  return (
    event.key === "Tab" && event.ctrlKey && !event.altKey && !event.metaKey
  );
}

function isNewSessionKey(event: KeyboardEvent) {
  return (
    isPrimaryKey(event) &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === "n"
  );
}

/** The path `step` places after `from`, or the first or last one. */
function stepPath(paths: string[], from: string, step: 1 | -1) {
  const index = paths.indexOf(from);

  return index === -1
    ? paths.at(step === 1 ? 0 : -1)
    : paths[(index + step + paths.length) % paths.length];
}

function scrollToPicked(row: HTMLLIElement | null) {
  row?.scrollIntoView({ block: "nearest" });
}

/**
 * Session shortcuts of Code mode. Cmd+N (Ctrl+N off a Mac) starts a session.
 * Ctrl+Tab shows the project's chats, in the sidebar's order: Tab and
 * Shift+Tab move, letting go of Ctrl or Enter opens the picked chat, Esc cancels.
 */
export function CodeModeSessionSwitcher({
  projectPath,
}: {
  projectPath: string | null;
}) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  // The picked chat's path while the switcher is open.
  const [picked, setPicked] = useState<string | null>(null);

  // The sidebar's list is not on screen while the sidebar is collapsed.
  const { data } = useQuery({
    enabled: projectPath !== null,
    queryFn: () => client.listCodeSessions(projectPath ?? ""),
    queryKey: queryKeys.codeSessions(projectPath ?? ""),
  });

  const chats = (data?.sessions ?? []).map((session) => ({
    path: buildChatPath(session.profileId, session.id),
    title: codeSessionTitle(session),
  }));

  // Empty too when a refresh took the picked chat off the list.
  const pickedChat = chats.find((chat) => chat.path === picked);

  const open = (path: string | undefined) => {
    setPicked(null);

    if (path && path !== pathname) {
      navigate(path);
    }
  };

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const active = pickedChat?.path ?? null;

    // Ctrl went up where the window did not see it, such as in an iframe.
    if (active && !event.ctrlKey) {
      setPicked(null);

      return;
    }

    if (isSwitchKey(event)) {
      const paths = chats.map((chat) => chat.path);
      const step = event.shiftKey ? -1 : 1;

      setPicked(stepPath(paths, active ?? pathname, step) ?? null);
    } else if (isNewSessionKey(event)) {
      open(PAGE_PATHS.chat);
    } else if (event.key === "Enter" && active) {
      open(active);
    } else if (event.key === "Escape" && active) {
      setPicked(null);
    } else {
      return;
    }

    // Capture phase, so it works while the terminal has the keys.
    event.preventDefault();
    event.stopPropagation();
  });

  const onKeyUp = useEffectEvent((event: KeyboardEvent) => {
    // With both Ctrl keys down, the first one up still leaves ctrlKey set.
    if (event.key === "Control" && !event.ctrlKey && picked) {
      open(pickedChat?.path);
    }
  });

  useEffect(() => {
    const down = (event: KeyboardEvent) => onKeyDown(event);
    const up = (event: KeyboardEvent) => onKeyUp(event);
    // Another app gets the key-up, so leaving the window cancels.
    const cancel = () => setPicked(null);

    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", cancel);

    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("blur", cancel);
    };
  }, []);

  // Not a Dialog: that takes the focus, and the composer or the terminal must
  // still have it after Esc.
  const popup = pickedChat ? (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 px-4 pt-[22vh]">
      <ul
        aria-label="Switch session"
        className="max-h-[60vh] w-full max-w-160 overflow-y-auto rounded-2xl border border-border bg-popover p-2.5 text-popover-foreground shadow-2xl"
      >
        {chats.map((chat) => {
          const current = chat.path === picked;

          return (
            <li
              aria-current={current ? "true" : undefined}
              className={cn(
                "flex h-9 items-center gap-2.5 rounded-lg px-3 text-sm",
                current && "bg-foreground/10"
              )}
              key={chat.path}
              ref={current ? scrollToPicked : undefined}
            >
              <SourceCodeIcon aria-hidden className="size-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{chat.title}</span>
              {current ? (
                <span className="-mr-1 flex size-6 shrink-0 items-center justify-center rounded-md bg-foreground text-background">
                  <ArrowTurnBackwardIcon aria-hidden className="size-3.5" />
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  ) : null;

  return (
    <>
      {popup ? createPortal(popup, document.body) : null}
      <span aria-live="polite" className="sr-only">
        {pickedChat?.title}
      </span>
    </>
  );
}
