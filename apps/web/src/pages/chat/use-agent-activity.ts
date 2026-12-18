import { useEffect, useMemo, useRef, useState } from "react";
import type { AgentActivity } from "@/components/moodstone";
import type { ChatListItem } from "@/lib/chat-history";
import { deriveAgentActivity } from "@/pages/chat/chat-page.shared";

/** Long enough to see the celebration, short enough not to look stuck. */
const DONE_ACTIVITY_MS = 2400;

export function useAgentActivity(
  busy: boolean,
  messages: ChatListItem[],
  lastSuccessfulTurnAt: number | null,
  sessionId: string
): AgentActivity {
  const [celebrating, setCelebrating] = useState(false);
  const seen = useRef({ sessionId, turnAt: lastSuccessfulTurnAt });

  useEffect(() => {
    // The timestamp survives a session change: opening another chat must not
    // replay the flash of the one that just finished.
    if (seen.current.sessionId !== sessionId) {
      seen.current = { sessionId, turnAt: lastSuccessfulTurnAt };
      setCelebrating(false);

      return;
    }

    if (
      lastSuccessfulTurnAt === null ||
      seen.current.turnAt === lastSuccessfulTurnAt
    ) {
      return;
    }

    seen.current.turnAt = lastSuccessfulTurnAt;
    setCelebrating(true);
    const timer = setTimeout(() => setCelebrating(false), DONE_ACTIVITY_MS);

    return () => clearTimeout(timer);
  }, [lastSuccessfulTurnAt, sessionId]);

  return useMemo(
    () => deriveAgentActivity(busy, messages, celebrating),
    [busy, messages, celebrating]
  );
}
