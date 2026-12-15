import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import type { CreateProviderRequest } from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AppContext } from "@/context/app-context-shared";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { useProviderSetupForm } from "@/hooks/use-provider-setup-form";
import { client } from "@/lib/client";
import { PROVIDER_OPTIONS, providerOptionKey } from "@/lib/models";
import { queryKeys } from "@/lib/query-keys";
import { ProviderSelect } from "./ProviderSelect";
import { ProviderSetupForm, ProviderSetupFormBody } from "./ProviderSetupForm";
import { AddProviderDialog } from "./settings/ProviderSettingsCard";

let container: HTMLDivElement;

let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
});

async function renderForm(
  showModelPicker?: boolean,
  extra: Partial<ComponentProps<typeof ProviderSetupForm>> = {}
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider
          value={
            /* SAFETY: The form reads only isAuthenticated before anything is submitted. */
            { isAuthenticated: false } as AuthContextValue
          }
        >
          <AppContext.Provider
            value={
              /* SAFETY: createProvider is only called on submit, which this test never does. */
              {
                createProvider: () => Promise.reject(new Error("unused")),
              } as never
            }
          >
            <ProviderSetupForm showModelPicker={showModelPicker} {...extra} />
          </AppContext.Provider>
        </AuthContext.Provider>
      </QueryClientProvider>
    )
  );
}

// Setup keeps the provider's default model: a first-time user cannot judge
// one model name against another. Settings still lets an admin choose.
test("setup hides the model picker and Settings keeps it", async () => {
  // OpenAI shows its model list as one line until the user opens it.
  const modelsField = 'label[for="catalog-models-edit"]';

  await renderForm();
  expect(container.querySelector(modelsField)).not.toBeNull();

  await renderForm(false);
  expect(container.querySelector(modelsField)).toBeNull();
  expect(container.querySelector("#provider")).not.toBeNull();
});

test("switching to a provider with no models does not save the last provider's model", async () => {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });

  queryClient.setQueryData(queryKeys.models, {
    catalog: [
      {
        default: true,
        id: "opencode-go/kimi-k2.7-code",
        name: "Kimi",
        provider: "opencode_go",
      },
    ],
  });
  queryClient.setQueryData(queryKeys.providers, { providers: [] });

  const requests: CreateProviderRequest[] = [];
  let form: ReturnType<typeof useProviderSetupForm> | undefined;

  function Harness() {
    form = useProviderSetupForm();

    return null;
  }

  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider
          value={
            /* SAFETY: The hook reads only isAuthenticated from auth. */
            { isAuthenticated: true } as AuthContextValue
          }
        >
          <AppContext.Provider
            value={
              /* SAFETY: The hook reads only createProvider from the app context. */
              {
                createProvider: (request: CreateProviderRequest) => {
                  requests.push(request);

                  return Promise.reject(new Error("stop after capture"));
                },
              } as never
            }
          >
            <Harness />
          </AppContext.Provider>
        </AuthContext.Provider>
      </QueryClientProvider>
    )
  );

  await act(async () => form?.handleProviderSelect("opencode_go"));
  expect(form?.selectedModel).toBe("opencode-go/kimi-k2.7-code");

  await act(async () => form?.handleProviderSelect("minimax"));
  await act(async () => form?.handleApiKeyChange("test-key"));

  /* SAFETY: handleSubmit calls only preventDefault on the event. */
  const submit = { preventDefault: () => undefined } as never;

  await act(async () => form?.handleSubmit(submit));

  // The server rejects a discovery provider with no model, so Add stops here.
  expect(requests).toHaveLength(0);
  expect(form?.modelsError).not.toBeNull();

  await act(async () =>
    form?.handleCustomModelsChange([{ id: "MiniMax-M3", name: "" }])
  );
  await act(async () => form?.handleSubmit(submit));

  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    customModels: [{ default: true, id: "MiniMax-M3" }],
    model: "MiniMax-M3",
    type: "minimax",
  });

  queryClient.clear();
});

test("setup lists a discovery provider's models with the typed key", async () => {
  const discover = spyOn(client, "discoverModels").mockResolvedValue(
    /* SAFETY: The browse list reads only customModels from the response. */
    { customModels: [{ id: "llama-4-scout" }] } as never
  );

  let form!: ReturnType<typeof useProviderSetupForm>;

  function Harness() {
    form = useProviderSetupForm();

    return <ProviderSetupFormBody form={form} showModelPicker={false} />;
  }

  await act(async () =>
    root.render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <AuthContext.Provider
          value={
            /* SAFETY: The form reads only isAuthenticated before anything is submitted. */
            { isAuthenticated: false } as AuthContextValue
          }
        >
          <AppContext.Provider
            value={
              /* SAFETY: createProvider is only called on submit, which this test never does. */
              {
                createProvider: () => Promise.reject(new Error("unused")),
              } as never
            }
          >
            <Harness />
          </AppContext.Provider>
        </AuthContext.Provider>
      </QueryClientProvider>
    )
  );

  try {
    await act(async () => form.handleProviderSelect("groq"));
    await act(async () => form.handleApiKeyChange("gsk_test"));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(container.querySelector('label[for="provider-models"]')).not.toBe(
      null
    );
    expect(discover.mock.calls).toEqual([
      [
        {
          apiKey: "gsk_test",
          baseUrl: "https://api.groq.com/openai/v1",
          provider: "openai_compatible",
        },
      ],
    ]);
  } finally {
    discover.mockRestore();
  }
});

test("the provider picker lists only providers", async () => {
  await act(async () =>
    root.render(
      <ProviderSelect onValueChange={() => undefined} value="openai" />
    )
  );

  const trigger = container.querySelector("button");

  await act(async () => trigger?.click());

  expect(document.body.querySelectorAll("[cmdk-item]")).toHaveLength(
    PROVIDER_OPTIONS.length
  );
});

test("a coding agent picked in Add provider is added with its own request", async () => {
  const createCodingAgent = spyOn(
    client,
    "createCodingAgentProvider"
  ).mockResolvedValue({
    acpAgent: { args: [], command: "claude" },
    agent: "claude",
    createdAt: "2026-12-16T00:00:00.000Z",
    enabledModelIds: ["sonnet"],
    label: "Claude Code",
    models: [{ id: "sonnet", name: "Sonnet" }],
  });

  const added: string[] = [];

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider
          value={
            /* SAFETY: The form reads only isAuthenticated before anything is submitted. */
            { isAuthenticated: false } as AuthContextValue
          }
        >
          <AppContext.Provider
            value={
              /* SAFETY: An LLM provider is never submitted in this test. */
              {
                createProvider: () => Promise.reject(new Error("unused")),
              } as never
            }
          >
            <AddProviderDialog
              codingAgents={{
                available: ["claude", "codex"],
                onAdded: (provider) => added.push(provider.agent),
              }}
              onAdded={() => undefined}
              onClosed={() => undefined}
              onOpenChange={() => undefined}
              open
            />
          </AppContext.Provider>
        </AuthContext.Provider>
      </QueryClientProvider>
    )
  );

  const trigger = document.body.querySelector<HTMLButtonElement>(
    '[aria-label="Select provider"]'
  );

  await act(async () => trigger?.click());

  const claude = [
    ...document.body.querySelectorAll<HTMLElement>("[cmdk-item]"),
  ].find((item) => item.textContent === "Claude Code");

  await act(async () => claude?.click());

  const submit = [...document.body.querySelectorAll("button")].find(
    (button) => button.textContent === "Add provider"
  );

  await act(async () => submit?.click());

  expect(createCodingAgent).toHaveBeenCalledWith("claude");
  expect(added).toEqual(["claude"]);

  createCodingAgent.mockRestore();
});

async function renderSetupHook() {
  let form!: ReturnType<typeof useProviderSetupForm>;

  function Probe() {
    form = useProviderSetupForm();

    return null;
  }

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider
          value={
            /* SAFETY: The form reads only isAuthenticated before anything is submitted. */
            { isAuthenticated: false } as AuthContextValue
          }
        >
          <AppContext.Provider
            value={
              /* SAFETY: Validation fails before createProvider runs. */
              {
                createProvider: () => Promise.reject(new Error("unused")),
              } as never
            }
          >
            <Probe />
          </AppContext.Provider>
        </AuthContext.Provider>
      </QueryClientProvider>
    )
  );

  return () => form;
}

// SAFETY: handleSubmit reads only preventDefault from the event.
const submitEvent = { preventDefault() {} } as React.FormEvent;

test("a field error clears when the user types in that field", async () => {
  const form = await renderSetupHook();
  await act(async () => form().handleProviderSelect("openai_compatible"));
  await act(async () => form().handleSubmit(submitEvent));
  expect(form().displayNameError).not.toBeNull();
  expect(form().baseUrlError).not.toBeNull();

  await act(async () => form().handleDisplayNameChange("verify-bs"));
  await act(async () => form().handleBaseUrlChange("https://example.test/v1"));
  expect(form().displayNameError).toBeNull();
  expect(form().baseUrlError).toBeNull();
});

test("a provider change drops the last provider's model and errors", async () => {
  const form = await renderSetupHook();
  await act(async () => form().handleProviderSelect("openai_compatible"));
  await act(async () => form().handleSubmit(submitEvent));
  await act(async () => form().handleDisplayNameChange("verify-bs custom"));
  await act(async () => form().handleApiKeyChange("sk-test-invalid"));
  await act(async () => form().setSelectedModel("gemini-2.5-flash"));

  await act(async () => form().handleProviderSelect("xai_oauth"));
  expect(form().selectedModel).toBe("");
  expect(form().displayName).toBe("");
  expect(form().apiKey).toBe("");
  expect(form().modelsError).toBeNull();
  expect(form().formError).toBeNull();
});

test("submit stays on and says what is missing", async () => {
  await renderForm();

  const submit = container.querySelector<HTMLButtonElement>(
    'button[type="submit"]'
  );

  expect(submit?.disabled).toBe(false);

  const form = await renderSetupHook();
  await act(async () => form().handleSubmit(submitEvent));
  expect(form().apiKeyError).not.toBeNull();
});

test("typed work marks the form dirty", async () => {
  const form = await renderSetupHook();
  expect(form().dirty).toBe(false);

  await act(async () => form().handleApiKeyChange("sk-test"));
  expect(form().dirty).toBe(true);
});

test("the discard step replaces the footer buttons", async () => {
  let discarded = false;

  await renderForm(false, {
    discardPrompt: {
      onDiscard: () => {
        discarded = true;
      },
      onKeep: () => undefined,
    },
    onCancel: () => undefined,
  });

  const discard = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Discard"
  );

  await act(async () => discard?.click());
  expect(discarded).toBe(true);
});

test("Edit models opens the same model list as Manage", async () => {
  await renderForm();

  const edit = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Edit models"
  );

  await act(async () => edit?.click());
  expect(
    container.querySelector('label[for="openai-provider-models"]')
  ).not.toBeNull();
});

test("a Custom endpoint with no name takes its host as the name", async () => {
  const form = await renderSetupHook();
  await act(async () => form().handleProviderSelect("openai_compatible"));
  await act(async () =>
    form().handleBaseUrlChange("https://api.example.test/v1")
  );
  await act(async () => form().handleBaseUrlBlur());
  expect(form().displayName).toBe("api.example.test");
});

test("a preset picked in the picker sets up its provider type under the preset's name", async () => {
  const preset = PROVIDER_OPTIONS.find((option) => option.preset);

  const base = PROVIDER_OPTIONS.find(
    (option) => option.id === preset?.id && !option.preset
  );

  if (!(preset && base)) {
    throw new Error("expected a preset and its base provider entry");
  }

  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });

  queryClient.setQueryData(queryKeys.providers, { providers: [] });

  let form!: ReturnType<typeof useProviderSetupForm>;

  function Harness() {
    form = useProviderSetupForm();

    return <ProviderSetupFormBody form={form} showModelPicker={false} />;
  }

  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider
          value={
            /* SAFETY: The form reads only isAuthenticated before anything is submitted. */
            { isAuthenticated: true } as AuthContextValue
          }
        >
          <AppContext.Provider
            value={
              /* SAFETY: createProvider is only called on submit, which this test never does. */
              {
                createProvider: () => Promise.reject(new Error("unused")),
              } as never
            }
          >
            <Harness />
          </AppContext.Provider>
        </AuthContext.Provider>
      </QueryClientProvider>
    )
  );

  const trigger = () => container.querySelector<HTMLButtonElement>("#provider");

  async function pick(option: (typeof PROVIDER_OPTIONS)[number]) {
    await act(async () => trigger()?.click());

    const item = [
      ...document.body.querySelectorAll<HTMLElement>("[cmdk-item]"),
    ].find((element) => element.textContent === option.label);

    await act(async () => item?.click());
  }

  await pick(preset);
  expect(form.selectedProvider).toBe(preset.id);
  expect(form.displayName).toBe(preset.label);
  expect(trigger()?.textContent).toBe(preset.label);
  // The name the form fills in is not typed work.
  expect(form.dirty).toBe(false);

  await pick(base);
  expect(form.selectedProvider).toBe(base.id);
  expect(form.displayName).not.toBe(preset.label);
  expect(trigger()?.textContent).toBe(base.label);

  await pick(preset);
  // The preset is added elsewhere: the form moves off it and drops the preset.
  await act(async () => {
    queryClient.setQueryData(queryKeys.providers, {
      providers: [{ label: preset.label, type: preset.id }],
    });
    // The query cache tells its observers on the next tick.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(form.selectedProvider).not.toBe(preset.id);
  expect(form.displayName).toBe("");
  expect(trigger()?.textContent).not.toBe(preset.label);

  queryClient.clear();
});

test("a saved preset and its base provider do not block each other", async () => {
  const preset = PROVIDER_OPTIONS.find((option) => option.preset);

  const base = PROVIDER_OPTIONS.find(
    (option) => option.id === preset?.id && !option.preset
  );

  if (!(preset && base)) {
    throw new Error("expected a preset and its base provider entry");
  }

  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });

  queryClient.setQueryData(queryKeys.models, { catalog: [] });

  let form!: ReturnType<typeof useProviderSetupForm>;

  function Harness() {
    form = useProviderSetupForm();

    return null;
  }

  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider
          value={
            /* SAFETY: The hook reads only isAuthenticated from auth. */
            { isAuthenticated: true } as AuthContextValue
          }
        >
          <AppContext.Provider
            value={
              /* SAFETY: createProvider is only called on submit, which this test never does. */
              {
                createProvider: () => Promise.reject(new Error("unused")),
              } as never
            }
          >
            <Harness />
          </AppContext.Provider>
        </AuthContext.Provider>
      </QueryClientProvider>
    )
  );

  async function saved(label: string) {
    await act(async () =>
      queryClient.setQueryData(queryKeys.providers, {
        providers: [{ id: "saved", label, type: base?.id }],
      })
    );
    await act(async () => form.handleProviderSelect("openai"));
  }

  await saved(preset.label);
  await act(async () => form.handleProviderSelect(preset.id, preset));
  expect(form.selectedOptionKey).toBe("openai");
  await act(async () => form.handleProviderSelect(base.id, base));
  expect(form.selectedOptionKey).toBe(base.id);

  await saved(base.label);
  await act(async () => form.handleProviderSelect(base.id, base));
  expect(form.selectedOptionKey).toBe("openai");
  await act(async () => form.handleProviderSelect(preset.id, preset));
  expect(form.selectedOptionKey === providerOptionKey(preset)).toBe(true);
  expect(form.displayName).toBe(preset.label);

  queryClient.clear();
});
