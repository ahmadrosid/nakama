import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type {
  CodingAgentProviderSummary,
  ListCodingAgentProvidersResponse,
  SetupAuthRequest,
} from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { AppContext } from "@/context/app-context-shared";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { client } from "@/lib/client";
import { SetupStepProvider } from "./SetupStepProvider";
import { SetupWizard } from "./SetupWizard";

const DRAFT_KEY = "nakama:setup-account-draft";

const previousSessionStorage = Object.getOwnPropertyDescriptor(
  globalThis,
  "sessionStorage"
);

let container: HTMLDivElement;

let root: Root | null = null;

beforeEach(() => {
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: window.sessionStorage,
    writable: true,
  });
  sessionStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";

  if (previousSessionStorage) {
    Object.defineProperty(globalThis, "sessionStorage", previousSessionStorage);
  } else {
    Reflect.deleteProperty(globalThis, "sessionStorage");
  }
});

async function renderWizard(
  setup: (request: SetupAuthRequest) => Promise<void> = () => Promise.resolve()
) {
  await act(async () => root?.unmount());
  root = createRoot(container);

  const queryClient = new QueryClient({
    defaultOptions: { queries: { enabled: false, retry: false } },
  });

  await act(async () =>
    root?.render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <AuthContext.Provider
            value={
              /* SAFETY: The wizard steps read only setup from auth. */
              { setup } as AuthContextValue
            }
          >
            <AppContext.Provider
              value={
                /* SAFETY: The wizard reads only health from the app context. */
                { health: { userConfigured: false } } as never
              }
            >
              <SetupWizard onComplete={() => undefined} />
            </AppContext.Provider>
          </AuthContext.Provider>
        </MemoryRouter>
      </QueryClientProvider>
    )
  );
}

function input(id: string): HTMLInputElement {
  const element = container.querySelector<HTMLInputElement>(`#${id}`);

  if (!element) {
    throw new Error(`Missing input #${id}`);
  }

  return element;
}

async function typeInto(id: string, value: string) {
  const element = input(id);

  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )?.set?.call(element, value);
    element.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}

async function submit(id: string) {
  await act(async () => input(id).closest("form")?.requestSubmit());
}

async function completeAccountStep() {
  await typeInto("setup-name", "Jane Admin");
  await typeInto("setup-email", "admin@example.com");
  await typeInto("setup-phone", "+628123456789");
  await typeInto("setup-password", "correct-horse");
  await typeInto("setup-confirm", "correct-horse");
  await submit("setup-name");
}

async function completeOrganizationStep() {
  await typeInto("setup-org-name", "Acme");
  await submit("setup-org-name");
}

test("a reload on step 2 returns to step 1 with the fields filled except passwords", async () => {
  await renderWizard();
  await completeAccountStep();
  expect(container.querySelector("#setup-org-name")).not.toBeNull();

  await renderWizard();

  expect(input("setup-name").value).toBe("Jane Admin");
  expect(input("setup-email").value).toBe("admin@example.com");
  expect(input("setup-phone").value).toBe("+628123456789");
  expect(input("setup-password").value).toBe("");
  expect(input("setup-confirm").value).toBe("");
});

test("a broken stored draft starts step 1 empty", async () => {
  sessionStorage.setItem(DRAFT_KEY, "{not json");
  await renderWizard();
  expect(input("setup-name").value).toBe("");

  sessionStorage.setItem(DRAFT_KEY, "null");
  await renderWizard();
  expect(input("setup-name").value).toBe("");

  await completeAccountStep();

  expect(JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? "null")).toEqual({
    email: "admin@example.com",
    name: "Jane Admin",
    phone: "+628123456789",
  });
});

test("stores and restores an empty phone as an empty string", async () => {
  await renderWizard();
  await typeInto("setup-name", "Jane Admin");
  await typeInto("setup-email", "admin@example.com");
  await typeInto("setup-password", "correct-horse");
  await typeInto("setup-confirm", "correct-horse");
  await submit("setup-name");

  expect(JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? "null")).toEqual({
    email: "admin@example.com",
    name: "Jane Admin",
    phone: "",
  });

  await renderWizard();

  expect(input("setup-name").value).toBe("Jane Admin");
  expect(input("setup-phone").value).toBe("");
});

test("moves to step 2 when the draft cannot be saved", async () => {
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    },
    writable: true,
  });
  await renderWizard();
  await completeAccountStep();

  expect(container.querySelector("#setup-org-name")).not.toBeNull();
});

test("clears the stored draft once setup succeeds", async () => {
  const requests: SetupAuthRequest[] = [];

  await renderWizard((request) => {
    requests.push(request);

    return Promise.resolve();
  });
  await completeAccountStep();
  expect(sessionStorage.getItem(DRAFT_KEY)).not.toBeNull();
  await completeOrganizationStep();

  expect(requests).toHaveLength(1);
  expect(requests[0]?.admin.password).toBe("correct-horse");
  expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull();
});

test("keeps the stored draft when setup fails", async () => {
  await renderWizard(() => Promise.reject(new Error("Setup failed")));
  await completeAccountStep();
  await completeOrganizationStep();

  expect(container.querySelector("#setup-org-name")).not.toBeNull();
  expect(sessionStorage.getItem(DRAFT_KEY)).not.toBeNull();
});

const CLAUDE: CodingAgentProviderSummary = {
  acpAgent: { args: ["claude-agent-acp"], command: "bun" },
  agent: "claude",
  createdAt: "2026-12-30T00:00:00.000Z",
  enabledModelIds: ["default"],
  label: "Claude Code",
  modelEfforts: {},
  models: [{ efforts: [], id: "default", name: "Default" }],
};

function stubProviderStep(list: ListCodingAgentProvidersResponse) {
  const spies = {
    create: spyOn(client, "createCodingAgentProvider").mockResolvedValue(
      CLAUDE
    ),
    list: spyOn(client, "listCodingAgentProviders").mockResolvedValue(list),
    profiles: spyOn(client, "listProfiles").mockResolvedValue(
      /* SAFETY: The step reads only these fields of a profile. */
      {
        profiles: [
          { id: "starter", isDefault: true, isSuper: false },
          { id: "super", isDefault: false, isSuper: true },
          { id: "other", isDefault: false, isSuper: false },
        ],
      } as never
    ),
    update: spyOn(client, "updateProfile").mockResolvedValue(
      /* SAFETY: The step does not read the updated profile. */
      {} as never
    ),
  };

  return {
    ...spies,
    [Symbol.dispose]() {
      for (const spy of Object.values(spies)) {
        spy.mockRestore();
      }
    },
  };
}

async function renderProviderStep(isPlatformAdmin = true) {
  const steps: string[] = [];
  root = createRoot(container);

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  await act(async () =>
    root?.render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider
          value={
            /* SAFETY: The step reads only these two fields from auth. */
            {
              isAuthenticated: false,
              user: { isPlatformAdmin },
            } as AuthContextValue
          }
        >
          <AppContext.Provider
            value={
              /* SAFETY: No LLM provider is submitted in these tests. */
              {
                createProvider: () => Promise.reject(new Error("unused")),
              } as never
            }
          >
            <SetupStepProvider
              onNext={() => steps.push("next")}
              onSkip={() => steps.push("skip")}
            />
          </AppContext.Provider>
        </AuthContext.Provider>
      </QueryClientProvider>
    )
  );

  return steps;
}

async function waitFor(check: () => boolean) {
  const deadline = Date.now() + 2000;

  while (!check() && Date.now() < deadline) {
    await act(() => Bun.sleep(0));
  }

  expect(check()).toBe(true);
}

function offeredProviders() {
  return [...document.body.querySelectorAll<HTMLElement>("[cmdk-item]")];
}

async function openProviderList() {
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('[aria-label="Select provider"]')
      ?.click()
  );
}

async function continueWithClaude() {
  const claude = () =>
    offeredProviders().find((item) => item.textContent === "Claude Code");

  await openProviderList();
  await waitFor(() => claude() !== undefined);
  await act(async () => claude()?.click());
  await act(async () => container.querySelector("form")?.requestSubmit());
}

test("a coding agent picked in the provider step runs the starter profiles", async () => {
  using api = stubProviderStep({
    installedAgents: ["claude"],
    providers: [],
  });

  const steps = await renderProviderStep();
  await continueWithClaude();
  await waitFor(() => steps.length > 0);

  expect(api.create.mock.calls).toEqual([[{ agent: "claude" }]]);
  expect(api.update.mock.calls).toEqual([
    ["starter", { acpAgent: CLAUDE.acpAgent }],
    ["super", { acpAgent: CLAUDE.acpAgent }],
  ]);
  expect(steps).toEqual(["next"]);
});

test("a coding agent that is already added is used and not added again", async () => {
  using api = stubProviderStep({
    installedAgents: ["claude"],
    providers: [CLAUDE],
  });

  const steps = await renderProviderStep();
  await continueWithClaude();
  await waitFor(() => steps.length > 0);

  expect(api.create).not.toHaveBeenCalled();
  expect(api.update).toHaveBeenCalledTimes(2);
  expect(steps).toEqual(["next"]);
});

test("a coding agent that cannot start keeps the provider step open", async () => {
  using api = stubProviderStep({
    installedAgents: ["claude"],
    providers: [],
  });

  api.create.mockRejectedValue(new Error("Claude is not signed in."));

  const steps = await renderProviderStep();
  await continueWithClaude();
  await waitFor(() => container.querySelector('[role="alert"]') !== null);

  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "Claude is not signed in."
  );
  expect(container.querySelector("form")).not.toBeNull();
  expect(api.update).not.toHaveBeenCalled();
  expect(steps).toEqual([]);
});

test("the provider step offers only installed agents, to platform admins", async () => {
  using api = stubProviderStep({
    installedAgents: ["codex"],
    providers: [],
  });

  const offers = (label: string) =>
    offeredProviders().some((item) => item.textContent === label);

  await renderProviderStep();
  await openProviderList();
  await waitFor(() => offers("Codex"));
  expect(offers("Claude Code")).toBe(false);

  await act(async () => root?.unmount());
  api.list.mockClear();

  await renderProviderStep(false);
  await openProviderList();

  expect(offers("OpenAI")).toBe(true);
  expect(offers("Codex")).toBe(false);
  expect(api.list).not.toHaveBeenCalled();
});
