import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type {
  CodingAgentModel,
  CodingAgentProviderSummary,
  ListCodingAgentProvidersResponse,
} from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { CodeModeNewSession } from "@/components/CodeModeNewSession";
import { AppContext } from "@/context/app-context-shared";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { client } from "@/lib/client";
import { takeCodeTask } from "@/lib/code-mode";
import { queryKeys } from "@/lib/query-keys";

const previousLocalStorage = Object.getOwnPropertyDescriptor(
  globalThis,
  "localStorage"
);

const cleanups: Array<() => Promise<void>> = [];

beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: window.localStorage,
    writable: true,
  });
  localStorage.clear();
});

async function unmountSessions() {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
}

afterEach(async () => {
  await unmountSessions();

  takeCodeTask("s1");

  if (previousLocalStorage) {
    Object.defineProperty(globalThis, "localStorage", previousLocalStorage);
  } else {
    Reflect.deleteProperty(globalThis, "localStorage");
  }
});

function authFor(orgId: string, isPlatformAdmin = true, userId = "u1") {
  // SAFETY: the picker reads only activeOrg and user from the auth context.
  return {
    activeOrg: { id: orgId, role: isPlatformAdmin ? "admin" : "member" },
    user: { id: userId, isPlatformAdmin },
  } as AuthContextValue;
}

const EFFORTS = [
  { id: "low", name: "Low" },
  { id: "medium", name: "Medium" },
  { id: "high", name: "High" },
];

function codingAgent(
  agent: CodingAgentProviderSummary["agent"],
  label: string,
  models: CodingAgentModel[],
  modelEfforts: Record<string, string> = {}
): CodingAgentProviderSummary {
  return {
    acpAgent: { args: [], command: agent },
    agent,
    createdAt: "2026-12-01T00:00:00Z",
    enabledModelIds: models.map((model) => model.id),
    label,
    modelEfforts,
    models,
  };
}

const CLAUDE = codingAgent(
  "claude",
  "Claude Code",
  [
    { efforts: EFFORTS, id: "opus", name: "Opus 5.5" },
    { efforts: [], id: "shared", name: "Shared" },
  ],
  { opus: "medium" }
);

const CODEX = codingAgent("codex", "Codex", [
  { efforts: [], id: "shared", name: "Shared" },
]);

const CATALOG: ListCodingAgentProvidersResponse = {
  installedAgents: ["claude", "codex"],
  providers: [CLAUDE, CODEX],
};

const MODELS = {
  currentProviderId: "pv1",
  displayName: null,
  models: [{ id: "m1", name: "One", provider: "openai", providerId: "pv1" }],
  provider: null,
  providers: [],
};

async function waitFor<T>(find: () => T | null | undefined): Promise<T> {
  for (let tries = 0; tries < 50; tries++) {
    const found = find();

    if (found) {
      return found;
    }

    await act(() => Bun.sleep(10));
  }

  throw new Error("Element not found");
}

function setInputValue(
  input: HTMLInputElement | HTMLTextAreaElement,
  text: string
) {
  const setValue = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(input),
    "value"
  )?.set;

  setValue?.call(input, text);
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
}

function rowsIn(group: string) {
  const heading = [
    ...document.querySelectorAll<HTMLElement>("[cmdk-group-heading]"),
  ].find((element) => element.textContent?.startsWith(group));

  return [
    ...(heading
      ?.closest("[cmdk-group]")
      ?.querySelectorAll<HTMLElement>('[role="option"]') ?? []),
  ];
}

function rowIn(group: string, name: string) {
  return rowsIn(group).find((row) => row.textContent?.includes(name));
}

function allRows() {
  return [...document.querySelectorAll<HTMLElement>('[role="option"]')];
}

function searchField() {
  return document.querySelector<HTMLInputElement>(
    'input[aria-label="Search models"]'
  );
}

async function renderNewSession(auth = authFor("org-a"), models = MODELS) {
  const spies = {
    codingAgents: spyOn(client, "listCodingAgentProviders").mockResolvedValue(
      CATALOG
    ),
    create: spyOn(client, "createCodeSession").mockResolvedValue({
      profileId: "p1",
      sessionId: "s1",
    }),
    profiles: spyOn(client, "listProfiles").mockResolvedValue({
      // SAFETY: the composer reads only isDefault and model of a profile.
      profiles: [{ id: "p1", isDefault: true, model: "pv1::m1" } as never],
    }),
    projects: spyOn(client, "listCodeProjects").mockResolvedValue({
      projects: [
        {
          absolutePath: "/repo/app",
          branch: "main",
          name: "app",
          path: "~/app",
        },
      ],
    }),
  };

  const queryClient = new QueryClient();
  queryClient.setQueryData(queryKeys.codingAgentProviders, CATALOG);

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    for (const spy of Object.values(spies)) {
      spy.mockRestore();
    }

    await act(async () => root.unmount());
    container.remove();
  });

  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <AppContext.Provider
          value={
            /* SAFETY: The composer reads only models from the app context. */
            { models } as never
          }
        >
          <AuthContext.Provider value={auth}>
            <MemoryRouter initialEntries={["/chat"]}>
              <Routes>
                <Route element={<CodeModeNewSession />} path="/chat" />
                <Route
                  element={<p data-testid="chat">opened</p>}
                  path="/chat/:profileId/:sessionId"
                />
              </Routes>
            </MemoryRouter>
          </AuthContext.Provider>
        </AppContext.Provider>
      </QueryClientProvider>
    );
  });

  const trigger = () =>
    container.querySelector<HTMLButtonElement>('button[aria-label^="Model"]');

  await waitFor(() => (trigger()?.disabled === false ? trigger() : null));

  const open = async () => {
    await act(async () => trigger()?.click());
    await waitFor(() => document.querySelector("[cmdk-root]"));
  };

  const pick = async (row: HTMLElement | undefined) => {
    expect(row).toBeDefined();
    await act(async () => row?.click());
  };

  const start = async (task: string) => {
    const box = await waitFor(() =>
      container.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Task"]'
      )
    );

    await act(async () => setInputValue(box, task));
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Start session"]')
        ?.click()
    );
  };

  return { container, open, pick, queryClient, spies, start, trigger };
}

async function chooseHighEffort() {
  const effort = await waitFor(() =>
    document.querySelector<HTMLButtonElement>(
      'button[aria-label^="Opus 5.5 effort"]'
    )
  );

  await act(async () => effort.click());

  const high = await waitFor(() =>
    [
      ...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]'),
    ].find((item) => item.textContent?.includes("High"))
  );

  await act(async () => high.click());
}

const member = authFor("org-a", false);

const noProvider = {
  ...MODELS,
  currentProviderId: "",
  models: [{ ...MODELS.models[0]!, providerId: "" }],
};

test("the permission picker shows Full access and stays off, since code chats do not ask yet", async () => {
  const { container } = await renderNewSession(member);

  const permission = container.querySelector<HTMLButtonElement>(
    'button[aria-label^="Permissions"]'
  );

  expect(permission?.textContent).toBe("Full access");
  expect(permission?.disabled).toBe(true);
});

test("starting a session creates a code chat with the picked model, opens it and queues the task", async () => {
  const { container, open, pick, spies, start, trigger } =
    await renderNewSession(member, {
      ...MODELS,
      models: [
        ...MODELS.models,
        { id: "m2", name: "Two", provider: "openai", providerId: "pv1" },
      ],
    });

  await waitFor(() => (trigger()?.textContent === "One" ? trigger() : null));
  await open();
  await pick(rowIn("OpenAI", "Two"));
  expect(trigger()?.textContent).toBe("Two");
  await start("Fix the build");
  await waitFor(() => container.querySelector('[data-testid="chat"]'));
  expect(spies.create).toHaveBeenCalledWith("/repo/app", "pv1::m2");
  expect(takeCodeTask("s1")).toBe("Fix the build");
  expect(takeCodeTask("s1")).toBeUndefined();
  expect(spies.codingAgents).not.toHaveBeenCalled();
});

test("a cached agent from a former admin cannot hide the native setup catalog", async () => {
  const { open, spies } = await renderNewSession(member, noProvider);
  await open();
  expect(allRows().map((row) => row.textContent)).toEqual([
    expect.stringContaining("One"),
  ]);
  expect(spies.codingAgents).not.toHaveBeenCalled();
});

test("an agent-only install hides the unconfigured catalog and requires an explicit pick", async () => {
  const { container, open, pick, spies, start } = await renderNewSession(
    authFor("org-a"),
    noProvider
  );

  await start("Fix the build");
  expect(spies.create).not.toHaveBeenCalled();
  await open();
  expect(rowIn("OpenAI", "One")).toBeUndefined();
  await pick(rowIn("Codex", "Shared"));
  expect(
    container.querySelector('button[aria-label^="Permissions"]')
  ).toBeNull();
  await start("Fix the build");
  await waitFor(() => container.querySelector('[data-testid="chat"]'));
  expect(spies.create).toHaveBeenCalledWith("/repo/app", {
    agent: "codex",
    modelId: "shared",
  });
});

test("a platform admin picks the agent's model when the same name and id also occur under a native provider", async () => {
  const { container, open, pick, spies, start, trigger } =
    await renderNewSession(authFor("org-a"), {
      ...MODELS,
      models: [
        ...MODELS.models,
        { id: "shared", name: "Shared", provider: "openai", providerId: "pv1" },
      ],
    });

  await open();
  expect(rowIn("OpenAI", "Shared")).toBeDefined();
  await pick(rowIn("Codex", "Shared"));
  expect(trigger()?.textContent).toContain("Codex");
  await start("Fix the build");
  await waitFor(() => container.querySelector('[data-testid="chat"]'));
  expect(spies.create).toHaveBeenCalledWith("/repo/app", {
    agent: "codex",
    modelId: "shared",
  });
});

test("the same model under two agents stays apart, and the chat starts on the picked agent", async () => {
  const { container, open, pick, spies, start, trigger } =
    await renderNewSession();

  await open();
  const claudeShared = rowIn("Claude Code", "Shared");
  const codexShared = rowIn("Codex", "Shared");

  expect(claudeShared).toBeDefined();
  expect(codexShared).toBeDefined();
  expect(codexShared).not.toBe(claudeShared);

  await pick(codexShared);

  expect(trigger()?.textContent).toContain("Shared");
  expect(trigger()?.textContent).toContain("Codex");
  expect(trigger()?.textContent).not.toContain("Claude Code");

  await start("Fix the build");
  await waitFor(() => container.querySelector('[data-testid="chat"]'));

  expect(spies.create).toHaveBeenCalledWith("/repo/app", {
    agent: "codex",
    modelId: "shared",
  });
});

test("the chat pins the default effort shown at submit", async () => {
  const { container, open, pick, spies, start, trigger } =
    await renderNewSession();

  await open();
  await pick(rowIn("Claude Code", "Opus 5.5"));

  expect(trigger()?.textContent).toContain("Opus 5.5");
  expect(trigger()?.textContent).toContain("Medium");

  await start("Fix the build");
  await waitFor(() => container.querySelector('[data-testid="chat"]'));

  expect(spies.create).toHaveBeenCalledWith("/repo/app", {
    agent: "claude",
    effort: "medium",
    modelId: "opus",
  });
});

test("an effort picked in the menu is sent with the agent and model", async () => {
  const { container, open, pick, spies, start, trigger } =
    await renderNewSession();

  await open();
  expect(document.querySelector('button[aria-label*="effort"]')).toBeNull();
  await pick(rowIn("Claude Code", "Opus 5.5"));
  await open();

  await chooseHighEffort();
  expect(trigger()?.textContent).toContain("High");
  await open();
  await pick(rowIn("Claude Code", "Opus 5.5"));
  expect(trigger()?.textContent).toContain("High");

  await start("Fix the build");
  await waitFor(() => container.querySelector('[data-testid="chat"]'));

  expect(spies.create).toHaveBeenCalledWith("/repo/app", {
    agent: "claude",
    effort: "high",
    modelId: "opus",
  });
});

test("a removed effort uses the displayed provider default", async () => {
  const { container, open, pick, queryClient, spies, start, trigger } =
    await renderNewSession();

  await open();
  await pick(rowIn("Claude Code", "Opus 5.5"));
  await open();
  await chooseHighEffort();
  expect(trigger()?.textContent).toContain("High");

  await act(async () =>
    queryClient.setQueryData(queryKeys.codingAgentProviders, {
      ...CATALOG,
      providers: [
        {
          ...CLAUDE,
          models: CLAUDE.models.map((model) => ({
            ...model,
            efforts: model.efforts.filter((effort) => effort.id !== "high"),
          })),
        },
        CODEX,
      ],
    })
  );

  await waitFor(() =>
    trigger()?.textContent?.includes("Medium") ? true : null
  );

  await start("Fix the build");
  await waitFor(() => container.querySelector('[data-testid="chat"]'));

  expect(spies.create).toHaveBeenCalledWith("/repo/app", {
    agent: "claude",
    effort: "medium",
    modelId: "opus",
  });
});

test("favorites are kept per user and org, listed once, and never change the pick", async () => {
  const first = await renderNewSession();

  await first.open();

  const star = rowIn(
    "Codex",
    "Shared"
  )?.parentElement?.querySelector<HTMLButtonElement>("button[aria-pressed]");

  expect(star?.getAttribute("aria-pressed")).toBe("false");
  await act(async () => {
    star?.focus();
    star?.click();
  });
  expect(document.activeElement?.closest("[cmdk-root]")).not.toBeNull();

  expect(rowsIn("Favorites").map((row) => row.textContent)).toEqual([
    expect.stringContaining("Codex"),
  ]);
  expect(rowIn("Codex", "Shared")).toBeUndefined();
  expect(rowIn("Claude Code", "Shared")).toBeDefined();
  expect(first.trigger()?.textContent).toContain("One");

  await unmountSessions();

  const again = await renderNewSession();
  await again.open();
  expect(rowsIn("Favorites")).toHaveLength(1);

  await unmountSessions();

  const otherOrg = await renderNewSession(authFor("org-b"));
  await otherOrg.open();
  expect(rowsIn("Favorites")).toHaveLength(0);

  await unmountSessions();

  const otherUser = await renderNewSession(authFor("org-a", true, "u2"));
  await otherUser.open();
  expect(rowsIn("Favorites")).toHaveLength(0);
});

test("the filter strip and search narrow the rows by agent, name or id", async () => {
  const { open } = await renderNewSession();

  await open();

  const filter = (label: string) =>
    document.querySelector<HTMLButtonElement>(
      `button[aria-pressed][aria-label="${label}"]`
    );

  expect(filter("All models")?.getAttribute("aria-pressed")).toBe("true");
  expect(filter("Native")).not.toBeNull();
  expect(filter("Claude Code")).not.toBeNull();

  await act(async () => filter("Codex")?.click());

  expect(filter("Codex")?.getAttribute("aria-pressed")).toBe("true");
  expect(allRows()).toHaveLength(1);
  expect(rowIn("Codex", "Shared")?.getAttribute("aria-selected")).toBe("true");

  await act(async () => filter("All models")?.click());
  expect(allRows()).toHaveLength(4);

  const search = await waitFor(searchField);

  for (const [query, count] of [
    ["codex", 1],
    ["opus", 1],
    ["m1", 1],
    ["shared", 2],
  ] as const) {
    await act(async () => setInputValue(search, query));
    expect(allRows()).toHaveLength(count);
  }
});

test("number keys pick rows in list order, while digits typed in search stay in the search", async () => {
  const { open, trigger } = await renderNewSession();

  await open();

  const filter = document.querySelector<HTMLButtonElement>(
    'button[aria-label="Claude Code"]'
  );

  await act(async () => {
    filter?.focus();
    filter?.click();
  });
  await act(async () =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: "1" })
    )
  );

  expect(trigger()?.textContent).toContain("Opus 5.5");

  await open();

  for (const key of ["ArrowDown", "1"]) {
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key })
      )
    );
  }

  expect(trigger()?.textContent).toContain("One");

  await open();
  const search = await waitFor(searchField);

  await act(async () => {
    search.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: "3" })
    );
    setInputValue(search, "3");
  });

  expect(trigger()?.textContent).toContain("One");
  expect(search.value).toBe("3");
});

for (const [reason, catalog] of [
  ["removed", { ...CATALOG, providers: [CLAUDE] }],
  ["uninstalled", { ...CATALOG, installedAgents: ["claude"] }],
] as const) {
  test(`the picker removes a previously selected agent when ${reason}`, async () => {
    const { container, open, pick, queryClient, spies, start } =
      await renderNewSession();

    await open();
    await pick(rowIn("Codex", "Shared"));
    await act(async () =>
      queryClient.setQueryData(queryKeys.codingAgentProviders, catalog)
    );
    await waitFor(() => container.querySelector('[role="alert"]'));
    await start("Fix the build");
    expect(
      container.querySelector<HTMLButtonElement>(
        'button[aria-label="Start session"]'
      )?.disabled
    ).toBe(true);
    expect(spies.create).not.toHaveBeenCalled();
    await open();
    expect(rowIn("Codex", "Shared")).toBeUndefined();
  });
}

test("searching a shared name shows the distinct model ids", async () => {
  const { open, pick, queryClient, trigger } = await renderNewSession();
  const ids = ["a/fast", "b/turbo"];

  const provider = codingAgent(
    "opencode",
    "OpenCode",
    ids.map((id) => ({ id, name: "GPT", efforts: [] }))
  );

  await act(async () =>
    queryClient.setQueryData(queryKeys.codingAgentProviders, {
      providers: [provider],
      installedAgents: ["opencode"],
    })
  );
  await open();
  const search = await waitFor(searchField);
  await act(async () => setInputValue(search, "gpt"));
  expect(rowIn("OpenCode", "a/fast")).toBeDefined();
  await pick(rowIn("OpenCode", "b/turbo"));
  expect(trigger()?.title).toContain("b/turbo");
});

test("a member sees no coding agents or filters", async () => {
  const { open, spies } = await renderNewSession(authFor("org-a", false));

  await open();

  expect(allRows().map((row) => row.textContent)).toEqual([
    expect.stringContaining("One"),
  ]);
  expect(document.querySelector('button[aria-label="All models"]')).toBeNull();
  expect(spies.codingAgents).not.toHaveBeenCalled();
});

test("the native trigger names the source in a mixed catalog", async () => {
  const { trigger } = await renderNewSession();
  await waitFor(() =>
    trigger()?.textContent?.includes("One") ? trigger() : null
  );
  expect(trigger()?.textContent).toContain("OpenAI");
});
