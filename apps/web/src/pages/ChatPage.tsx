import { Button } from "@nakama/ui/button";
import { Spinner } from "@nakama/ui/spinner";
import { lazy, Suspense, useEffect } from "react";
import { Link } from "react-router-dom";
import { ChatComposerError } from "@/components/chat/chat-tips";
import { CodeBrowserPanel } from "@/components/chat/code-browser-panel";
import { useActiveChatProfileStore } from "@/context/active-chat-profile-store";
import { useBtwChatStore } from "@/context/btw-chat-store";
import { ChatPageContent } from "@/pages/chat/chat-page-content";
import { useChatPage } from "@/pages/chat/use-chat-page";

const BtwChatPanel = lazy(async () => ({
  default: (await import("@/components/chat/btw-chat")).BtwChatPanel,
}));

export function ChatPage() {
  const state = useChatPage();
  const openBtw = useBtwChatStore((store) => store.open);
  const btwOpen = useBtwChatStore((store) => store.chat !== null);

  useEffect(() => {
    const focusComposer = (event: KeyboardEvent) => {
      if (
        event.key !== "/" ||
        event.defaultPrevented ||
        event.isComposing ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        (event.target instanceof Element &&
          event.target.closest(
            'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="dialog"], [role="alertdialog"]'
          ))
      ) {
        return;
      }

      const composer = document.querySelector<HTMLTextAreaElement>(
        'textarea[name="message"]:not(:disabled):not([readonly])'
      );

      if (composer) {
        event.preventDefault();
        composer.focus();
      }
    };

    document.addEventListener("keydown", focusComposer);

    return () => document.removeEventListener("keydown", focusComposer);
  }, []);

  if (state.awaitingRouteSession) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-3">
        {state.error ? (
          <>
            <ChatComposerError message={state.error} />
            <Button
              nativeButton={false}
              render={<Link replace to="." />}
              size="sm"
              variant="outline"
            >
              Retry
            </Button>
          </>
        ) : (
          <Spinner className="size-6 text-muted-foreground" />
        )}
      </div>
    );
  }

  const content = (
    <ChatPageContent
      {...state}
      below={
        btwOpen ? (
          <Suspense fallback={null}>
            <BtwChatPanel />
          </Suspense>
        ) : null
      }
      onBtw={(question) =>
        openBtw({
          orgId: useActiveChatProfileStore.getState().orgId,
          profileId: state.profileId || null,
          question,
        })
      }
    />
  );

  const browserId = state.codeBrowserSessionId;

  if (!browserId || browserId !== state.session?.id) {
    return content;
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      {content}
      <CodeBrowserPanel
        key={browserId}
        openError={state.codeBrowserError}
        previewUrl={state.codeBrowserUrl}
        sessionId={browserId}
      />
    </div>
  );
}
