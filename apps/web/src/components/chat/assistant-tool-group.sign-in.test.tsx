import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { CHATGPT_SIGN_IN_EXPIRED_CODE } from "@nakama/core/api-error";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { client } from "@/lib/client";
import { AssistantTurnSegmentView } from "./assistant-tool-group";

const spies: { mockRestore: () => void }[] = [];

afterEach(() => {
  for (const spy of spies.splice(0)) {
    spy.mockRestore();
  }
});

async function renderExpiredSignIn(
  isPlatformAdmin: boolean,
  onRetryMessage: () => void,
  retryDisabled = false
) {
  const container = document.createElement("div");
  const root = createRoot(container);

  // SAFETY: the failed-reply card reads only `user` from auth.
  const auth = { user: { isPlatformAdmin } } as AuthContextValue;

  await act(async () =>
    root.render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <AuthContext.Provider value={auth}>
          <MemoryRouter>
            <AssistantTurnSegmentView
              onRetryMessage={onRetryMessage}
              retryDisabled={retryDisabled}
              segment={{
                kind: "text",
                message: {
                  content: "ChatGPT sign-in expired.",
                  failed: true,
                  failedCode: CHATGPT_SIGN_IN_EXPIRED_CODE,
                  id: "failed",
                  role: "assistant",
                },
              }}
            />
          </MemoryRouter>
        </AuthContext.Provider>
      </QueryClientProvider>
    )
  );

  return { container, root };
}

function findButton(scope: ParentNode, label: string) {
  return [...scope.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === label
  );
}

async function waitFor(done: () => boolean) {
  for (let i = 0; i < 400 && !done(); i++) {
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
  }
}

const oauth = {
  accessToken: "access",
  accountId: "account",
  expiresAt: "2030-01-01T00:00:00.000Z",
  refreshToken: "refresh",
};

function chatgptProviders(ids: string[]) {
  // SAFETY: the reconnect button reads only `id`, `type` and `hasApiKey`.
  return {
    defaultProviderId: ids[0] ?? null,
    providers: ids.map((id) => ({ hasApiKey: true, id, type: "chatgpt" })),
  } as Awaited<ReturnType<typeof client.listProviders>>;
}

/** Signs in through the dialog; resolves when the provider update is sent. */
async function reconnectFromChat(retryDisabled: boolean) {
  // SAFETY: the mutation does not read the update response.
  const updated = {} as Awaited<ReturnType<typeof client.updateProvider>>;
  const updateSpy = spyOn(client, "updateProvider").mockResolvedValue(updated);

  spies.push(
    spyOn(client, "listProviders").mockResolvedValue(
      chatgptProviders(["prov_1"])
    ),
    spyOn(client, "startChatgptOAuthDevice").mockResolvedValue({
      intervalSeconds: 1,
      sessionId: "device_1",
      userCode: "ABCD-1234",
      verificationUri: "https://auth.openai.com/codex/device",
    }),
    spyOn(client, "completeChatgptOAuthDevice").mockResolvedValue({
      chatgptOAuth: oauth,
      models: [],
    }),
    updateSpy,
    spyOn(window, "open").mockReturnValue(null)
  );

  const onRetry = mock(() => undefined);

  const { container, root } = await renderExpiredSignIn(
    true,
    onRetry,
    retryDisabled
  );

  const enabledReconnect = () => {
    const button = findButton(container, "Reconnect ChatGPT");

    return button && !button.disabled ? button : undefined;
  };

  await waitFor(() => Boolean(enabledReconnect()));
  await act(async () => enabledReconnect()?.click());
  await act(async () => findButton(document.body, "Reconnect")?.click());
  // The dialog closes in the same step that starts the retry, if any.
  await waitFor(() => !findButton(document.body, "Cancel"));

  return { onRetry, root, updateSpy };
}

test.each([
  ["then retries the turn", false, 1],
  ["and does not retry while retry is disabled", true, 0],
])(
  "a platform admin reconnects ChatGPT from an expired sign-in, %s",
  async (_name, retryDisabled, retries) => {
    const { onRetry, root, updateSpy } = await reconnectFromChat(retryDisabled);

    try {
      expect(updateSpy).toHaveBeenCalledWith("prov_1", { chatgptOAuth: oauth });
      expect(onRetry).toHaveBeenCalledTimes(retries);
    } finally {
      await act(async () => root.unmount());
    }
  }
);

test.each([
  [
    "two ChatGPT providers",
    () => Promise.resolve(chatgptProviders(["a", "b"])),
  ],
  ["a provider list that fails", () => Promise.reject(new Error("offline"))],
])(
  "with %s, reconnect sends the admin to provider settings",
  async (_name, list) => {
    const startSpy = spyOn(client, "startChatgptOAuthDevice");

    spies.push(
      spyOn(client, "listProviders").mockImplementation(list),
      startSpy
    );

    const { container, root } = await renderExpiredSignIn(
      true,
      () => undefined
    );

    const settingsLink = () =>
      container.querySelector<HTMLAnchorElement>(
        'a[href="/settings/providers"]'
      );

    try {
      await waitFor(() => Boolean(settingsLink()));

      expect(settingsLink()?.textContent).toContain("Reconnect ChatGPT");
      expect(startSpy).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
    }
  }
);

test("a member gets no reconnect button on an expired sign-in", async () => {
  const listSpy = spyOn(client, "listProviders");

  spies.push(listSpy);

  const { container, root } = await renderExpiredSignIn(false, () => undefined);

  try {
    expect(findButton(container, "Retry")).toBeDefined();
    expect(findButton(container, "Reconnect ChatGPT")).toBeUndefined();
    expect(listSpy).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});
