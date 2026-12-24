import { afterEach, expect, spyOn, test } from "bun:test";
import type { SessionJobsResponse } from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { client } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";
import { useChatJobs } from "./use-chat-jobs";

let root: Root | null = null;

afterEach(async () => {
  await act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function Probe(props: Parameters<typeof useChatJobs>[0]) {
  useChatJobs(props);

  return null;
}

test("shows a reply about an ended job once, and only when the page is idle", async () => {
  let status: SessionJobsResponse = { jobs: [], pending: false, wakeups: 2 };

  const getJobs = spyOn(client, "getSessionJobs").mockImplementation(
    async () => status
  );

  const queryClient = new QueryClient();
  const element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  let woke = 0;

  const onWake = () => {
    woke += 1;
  };

  const render = (idle: boolean) =>
    act(async () => {
      root?.render(
        <QueryClientProvider client={queryClient}>
          <Probe
            idle={idle}
            onWake={onWake}
            profileId="agent"
            sessionId="chat"
          />
        </QueryClientProvider>
      );
      await Bun.sleep(20);
    });

  const poll = () =>
    act(async () => {
      await queryClient.refetchQueries({
        queryKey: queryKeys.sessionJobs("chat"),
      });
      await Bun.sleep(20);
    });

  try {
    // Replies from before the page opened are already on it.
    await render(true);
    expect(woke).toBe(0);

    await render(false);
    status = { jobs: [], pending: false, wakeups: 3 };
    await poll();
    expect(woke).toBe(0);

    await render(true);
    expect(woke).toBe(1);
    await poll();
    expect(woke).toBe(1);
  } finally {
    getJobs.mockRestore();
  }
});
