import { afterEach, expect, spyOn, test } from "bun:test";
import type { CodingAgentUsageResponse } from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { CodeModeUsage } from "@/components/CodeModeUsage";
import { client } from "@/lib/client";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

async function waitFor<T>(find: () => T | null | undefined): Promise<T> {
  for (let tries = 0; tries < 400; tries++) {
    const found = find();

    if (found) {
      return found;
    }

    await act(() => Bun.sleep(10));
  }

  throw new Error("Element not found");
}

const MONTH: CodingAgentUsageResponse["month"] = {
  month: "2026-12",
  status: "ok",
  tokenLimit: 50_000_000,
  tokens: 28_900_000,
  turnLimit: 0,
  turns: 120,
  warningPercent: 80,
};

async function renderUsage(usage: CodingAgentUsageResponse) {
  const usageSpy = spyOn(client, "getCodingAgentUsage").mockResolvedValue(
    usage
  );

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    usageSpy.mockRestore();
    await act(async () => root.unmount());
    container.remove();
  });

  await act(async () => {
    root.render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <CodeModeUsage />
      </QueryClientProvider>
    );
  });

  return container;
}

function meterWidths(container: HTMLElement) {
  return [
    ...container.querySelectorAll<HTMLElement>('[data-slot="meter-fill"]'),
  ].map((fill) => fill.style.width);
}

test("shows the plan limits and the month quota the server sends", async () => {
  const container = await renderUsage({
    accounts: [
      {
        agent: "claude",
        label: "Claude Code",
        plan: {
          accountEmail: "dev@example.com",
          credits: null,
          extraUsage: false,
          limits: [
            {
              label: "5-hour limit",
              resetsAt: new Date(Date.now() + 5 * 3_600_000).toISOString(),
              usedPercent: 8,
            },
            { label: "Weekly limit", resetsAt: null, usedPercent: 130 },
          ],
          planName: "Pro",
          updatedAt: new Date().toISOString(),
        },
      },
    ],
    activity: null,
    byAgent: null,
    month: MONTH,
    monthSpend: { limitUsd: 150, usedUsd: 90 },
  });

  await waitFor(() => container.querySelector('[data-slot="meter-fill"]'));

  // Plan limits, then tokens and spend; a limit past 100% stops at full.
  expect(meterWidths(container)).toEqual(["8%", "100%", "57.8%", "60%"]);

  expect(
    container.querySelector('a[href="https://claude.ai/settings/usage"]')
  ).not.toBeNull();

  // Whole hours and whole dollars drop the zero part.
  expect(container.textContent).toContain("Resets in 5h (");
  expect(container.textContent).toContain("of $150");
  expect(container.textContent).not.toContain("$150.00");
});

test("a part the server cannot read yet draws no meter or chart", async () => {
  const container = await renderUsage({
    accounts: [{ agent: "opencode", label: "OpenCode", plan: null }],
    activity: null,
    byAgent: null,
    month: { ...MONTH, tokenLimit: 0 },
    monthSpend: null,
  });

  await waitFor(() =>
    container.querySelector('[aria-labelledby="code-settings-opencode"]')
  );

  expect(meterWidths(container)).toEqual([]);
  expect(container.querySelector('[role="img"]')).toBeNull();
  expect(container.querySelector("a[href]")).toBeNull();
});

test("the chart draws one bar per day, the tallest at full height", async () => {
  const container = await renderUsage({
    accounts: [],
    activity: {
      daily: [
        { day: "2026-12-15", totalTokens: 1000 },
        { day: "2026-12-16", totalTokens: 4000 },
        { day: "2026-12-17", totalTokens: 2000 },
      ],
      estimatedCostUsd: 1.5,
      sessions7d: 11,
      sessionsPrevious7d: 9,
      totalTokens: 7000,
    },
    byAgent: [
      {
        agent: "claude",
        estimatedCostUsd: 1,
        label: "Claude Code",
        sessions: 3,
        totalTokens: 5000,
      },
    ],
    month: MONTH,
    monthSpend: null,
  });

  const chart = await waitFor(() =>
    container.querySelector<HTMLElement>('[role="img"]')
  );

  const bars = [...chart.querySelectorAll<HTMLElement>(":scope > div")];

  expect(bars.map((bar) => bar.style.height)).toEqual(["25%", "100%", "50%"]);
});
