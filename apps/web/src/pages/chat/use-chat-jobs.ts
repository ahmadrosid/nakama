import type { AgentChannel } from "@nakama/core";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { client } from "@/lib/client";
import { isCodeModeAvailable } from "@/lib/code-mode";
import { queryKeys } from "@/lib/query-keys";

const POLL_MS = 3000;

/** The chat to follow, or null for one that cannot have jobs. */
export function jobsSessionId(
  channel: AgentChannel,
  session: { id: string } | null
): string | null {
  return channel === "code" && isCodeModeAvailable()
    ? (session?.id ?? null)
    : null;
}

/**
 * Follows the background jobs of an open Code chat. `onWake` runs when the
 * server started a reply because a job ended, once the page is idle.
 */
export function useChatJobs({
  idle,
  onWake,
  profileId,
  sessionId,
}: {
  idle: boolean;
  onWake: (profileId: string, sessionId: string) => void;
  profileId: string | null;
  /** Null for a chat that cannot have jobs. */
  sessionId: string | null;
}): void {
  const { data } = useQuery({
    enabled: sessionId !== null,
    queryFn: () => client.getSessionJobs(sessionId ?? ""),
    queryKey: queryKeys.sessionJobs(sessionId ?? ""),
    // A running reply can start a job, and a running job can end. The chat
    // page also refreshes this when a reply ends.
    refetchInterval: (query) =>
      idle && !query.state.data?.pending ? false : POLL_MS,
    // The first answer is the baseline, so an old one must not be it.
    gcTime: 0,
  });

  const seenRef = useRef<{ sessionId: string; wakeups: number } | null>(null);
  const wakeups = data?.wakeups;

  useEffect(() => {
    if (!sessionId || wakeups === undefined) {
      return;
    }

    const seen = seenRef.current;

    // The page loaded the chat itself, so earlier replies are on it.
    if (seen?.sessionId !== sessionId || wakeups < seen.wakeups) {
      seenRef.current = { sessionId, wakeups };

      return;
    }

    if (idle && profileId && wakeups > seen.wakeups) {
      seen.wakeups = wakeups;
      onWake(profileId, sessionId);
    }
  }, [idle, onWake, profileId, sessionId, wakeups]);
}
