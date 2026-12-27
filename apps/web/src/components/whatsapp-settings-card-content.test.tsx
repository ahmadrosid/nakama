import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import type { WhatsAppConversation } from "@nakama/core";
import {
  notifyManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { WhatsAppSettingsCard } from "@/components/WhatsAppSettingsCard";
import { WhatsAppSettingsCardContent } from "@/components/whatsapp-settings-card-content";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { ChannelProfileContext } from "@/hooks/use-app-queries";
import { client } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";

function authContextForTest(
  activeOrg: AuthContextValue["activeOrg"]
): AuthContextValue {
  return {
    activeOrg,
    archiveOrg: async () => undefined,
    createOrg: async () => undefined,
    isAuthenticated: true,
    isLoading: false,
    login: async () => {
      throw new Error("Login is not used in this test.");
    },
    logout: async () => undefined,
    orgs: [],
    platformOrgs: [],
    platformOrgsError: false,
    refreshPlatformOrgs: async () => undefined,
    refreshSession: async () => undefined,
    setup: async () => undefined,
    switchOrg: async () => undefined,
    updateOrg: async () => undefined,
    user: null,
  };
}

// A query result that lands between tests renders outside act(). React then
// schedules work that can run after the test DOM is gone.
notifyManager.setNotifyFunction((notify) => act(notify));

afterAll(() => {
  notifyManager.setNotifyFunction((notify) => notify());
});

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

function renderCard(
  overrides: Partial<ComponentProps<typeof WhatsAppSettingsCardContent>> = {},
  conversations?: WhatsAppConversation[]
) {
  const api = client.forOrg(null);
  const scope = spyOn(client, "forOrg").mockReturnValue(api);

  const list = spyOn(api, "listWhatsAppConversations").mockResolvedValue({
    conversations: conversations ?? [],
    truncated: false,
  });

  cleanups.push(() => {
    list.mockRestore();
    scope.mockRestore();
  });

  const props: ComponentProps<typeof WhatsAppSettingsCardContent> = {
    actionLabel: "Connect WhatsApp",
    allowAnyone: false,
    allowedPhoneSummary: "2 numbers",
    allowUnpairedGroupMembers: false,
    awaitingQr: false,
    canSave: false,
    configured: true,
    connected: true,
    copied: false,
    formError: null,
    linkError: null,
    linkedNumber: "+62***1234",
    linkingAfterScan: false,
    linkOwner: null,
    loadError: null,
    onAllowAnyoneChange: mock(),
    onAllowUnpairedGroupMembersChange: mock(),
    onCopyPairingCode: mock(),
    onManageAllowedPhones: mock(),
    onReconnect: mock(),
    onRegeneratePairingCode: mock(),
    onRequireGroupMentionChange: mock(),
    onSave: mock(),
    onSingleMessageRepliesChange: mock(),
    paired: true,
    pairingCode: null,
    qrCode: null,
    reconnectPending: false,
    regeneratePending: false,
    requireGroupMention: true,
    running: true,
    savePending: false,
    showQr: false,
    showReconnect: true,
    singleMessageReplies: false,
    statusLine: "Saved",
    worker: { process: { managed: false } },
    ...overrides,
  };

  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: conversations === undefined ? Number.POSITIVE_INFINITY : 0,
      },
    },
  });

  if (conversations === undefined) {
    queryClient.setQueryData(
      [...queryKeys.whatsapp.conversations, null, undefined],
      { conversations: [], truncated: false }
    );
  }

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={authContextForTest(null)}>
          <MemoryRouter>
            <WhatsAppSettingsCardContent {...props} />
          </MemoryRouter>
        </AuthContext.Provider>
      </QueryClientProvider>
    )
  );
  cleanups.push(async () => {
    await queryClient.cancelQueries();
    await act(async () => {
      root.unmount();
    });
    container.remove();
    queryClient.clear();
  });

  return { container, props };
}

const LINK_CARD = "section[aria-label='WhatsApp link status']";

function button(container: HTMLElement, label: string) {
  const result = Array.from(container.querySelectorAll("button")).find(
    (item) => item.textContent?.trim() === label
  );

  expect(result).toBeDefined();

  return result!;
}

test("linked account shows management once", () => {
  const { container, props } = renderCard();
  expect(container.querySelector(LINK_CARD)).toBeNull();
  expect(container.textContent).toContain("Connected");
  expect(container.textContent).toContain("+62***1234");
  expect(container.querySelectorAll("p[role='status']")).toHaveLength(1);
  const settings = container.querySelector("details.group");
  expect(settings?.hasAttribute("open")).toBe(false);
  act(() => button(container, "Edit").click());
  expect(props.onManageAllowedPhones).toHaveBeenCalledTimes(1);
});

test("conversations list chats and group them under the number that wrote in", async () => {
  const { container } = renderCard({}, [
    {
      group: false,
      id: "628111111111",
      name: "Budi",
      phone: "628111111111",
      sessions: [
        {
          active: false,
          branchMessageIndex: null,
          channel: "whatsapp",
          createdAt: "2026-12-01T00:00:00.000Z",
          id: "session_1",
          messageCount: 2,
          parentSessionId: null,
          pinned: false,
          preview: null,
          profileId: "profile_1",
          sortPosition: null,
          title: "Order status",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
    },
  ]);

  // The list arrives when the request settles, however long that takes.
  for (
    let tries = 0;
    tries < 200 && !container.querySelector("tbody a");
    tries += 1
  ) {
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
  }

  expect(container.querySelector("#whatsapp-allow-anyone")).not.toBeNull();

  const chat = container.querySelector("tbody a");
  expect(chat?.textContent).toBe("Order status");
  expect(chat?.getAttribute("href")).toBe("/chat/profile_1/session_1");
  expect(chat?.closest("tr")?.textContent).toContain("Budi");

  const numbers = Array.from(
    container.querySelectorAll<HTMLButtonElement>('button[role="tab"]')
  ).find((tab) => tab.textContent?.startsWith("Numbers"));

  act(() => numbers?.click());
  expect(container.querySelector("a")).toBeNull();
  expect(container.textContent).toContain("+628111111111");

  act(() =>
    container.querySelector<HTMLButtonElement>("button[aria-expanded]")?.click()
  );
  expect(container.querySelector("a")?.getAttribute("href")).toBe(
    "/chat/profile_1/session_1"
  );
});

for (const running of [true, false]) {
  test(`linked offline account retains access and recovery (running=${running})`, () => {
    const { container } = renderCard({ connected: false, running });
    expect(container.textContent).toContain("Offline");
    expect(container.querySelector(LINK_CARD)).toBeNull();
    expect(button(container, "Edit").disabled).toBe(false);
    expect(button(container, "Reconnect").disabled).toBe(false);
  });
}

test("saved pairing code alone does not return a linked account to setup", () => {
  const { container, props } = renderCard({ pairingCode: "12345678" });
  expect(container.querySelector(LINK_CARD)).toBeNull();
  act(() => button(container, "Copy").click());
  expect(props.onCopyPairingCode).toHaveBeenCalledTimes(1);
});

for (const state of [
  {
    canSave: true,
    configured: false,
    paired: false,
    running: false,
    status: "Not set up",
  },
  { paired: false, running: false, status: "Offline" },
  { awaitingQr: true, paired: false, status: "Getting QR code" },
  { linkingAfterScan: true, paired: false, status: "Linking" },
  { paired: false, running: true, status: "Not linked" },
  { paired: true, qrCode: "test-qr", showQr: true, status: "Waiting for scan" },
]) {
  test(`setup shows ${state.status}: ${JSON.stringify(state)}`, () => {
    const { status, ...overrides } = state;
    const { container } = renderCard(overrides);
    expect(container.querySelector(LINK_CARD)?.textContent).toContain(status);
    expect(container.querySelectorAll("p[role='status']")).toHaveLength(1);

    if (overrides.showQr) {
      expect(container.querySelector("svg")).not.toBeNull();
      expect(
        container.querySelector("ol[aria-label='Steps to connect WhatsApp']")
      ).not.toBeNull();
    }

    if (overrides.canSave) {
      expect(button(container, "Connect WhatsApp").disabled).toBe(false);
    }
  });
}

test("feedback remains outside collapsed settings and pending actions are disabled", () => {
  const { container } = renderCard({
    formError: "Request failed",
    pairingCode: "12345678",
    savePending: true,
    statusLine: "Request failed",
  });

  const alert = container.querySelector("[role='alert']");
  expect(alert).not.toBeNull();
  expect(alert?.closest("details")).toBeNull();
  expect(container.querySelectorAll("[role='alert']")).toHaveLength(1);
  expect(button(container, "Edit").disabled).toBe(true);
  expect(button(container, "New code").disabled).toBe(true);

  for (const control of container.querySelectorAll("[role='switch']")) {
    expect(control.hasAttribute("disabled")).toBe(true);
  }
});

test("access switches keep their save callbacks", () => {
  const { container, props } = renderCard();

  const switches =
    container.querySelectorAll<HTMLButtonElement>("[role='switch']");

  expect(switches).toHaveLength(4);
  act(() => switches[0]?.click());
  act(() => switches[1]?.click());
  act(() => switches[2]?.click());
  act(() => switches[3]?.click());
  expect(props.onAllowAnyoneChange).toHaveBeenCalledWith(true);
  expect(props.onRequireGroupMentionChange).toHaveBeenCalledWith(false);
  expect(props.onAllowUnpairedGroupMembersChange).toHaveBeenCalledWith(true);
  expect(props.onSingleMessageRepliesChange).toHaveBeenCalledWith(true);
});

test("relink with a QR code requires confirmation and permits cancellation", async () => {
  const { container, props } = renderCard();

  act(() => button(container, "Reconnect").click());
  const dialog = document.querySelector<HTMLElement>("[role='dialog']");
  expect(dialog).not.toBeNull();
  expect(props.onReconnect).not.toHaveBeenCalled();
  act(() => button(dialog!, "Cancel").click());
  expect(props.onReconnect).not.toHaveBeenCalled();
  act(() => button(container, "Reconnect").click());
  await act(async () =>
    button(
      document.querySelector<HTMLElement>("[role='dialog']")!,
      "Relink WhatsApp"
    ).click()
  );
  expect(props.onReconnect).toHaveBeenCalledTimes(1);
});

test("open access hides the connected number", () => {
  const { container } = renderCard({ allowAnyone: true });

  expect(
    Array.from(container.querySelectorAll("button")).some(
      (item) => item.textContent?.trim() === "Change number"
    )
  ).toBe(false);
  expect(container.querySelector("#whatsapp-allow-anyone")).not.toBeNull();
});

test("linked account can pair another phone without opening settings or relinking", () => {
  const { container, props } = renderCard();
  const getCode = button(container, "Change number");

  expect(getCode.closest("details")).toBeNull();
  expect(container.querySelector("ol")).toBeNull();
  act(() => getCode.click());
  expect(props.onRegeneratePairingCode).toHaveBeenCalledTimes(1);
  expect(document.querySelector("[role='dialog']")).toBeNull();
  expect(props.onReconnect).not.toHaveBeenCalled();
});

test("pairing code shows its steps and a new code needs no relink", () => {
  const { container, props } = renderCard({ pairingCode: "12345678" });
  const code = container.querySelector("code");

  expect(code?.textContent).toBe("12345678");
  expect(code?.closest("details")).toBeNull();
  expect(container.querySelectorAll("ol li")).toHaveLength(3);
  act(() => button(container, "New code").click());
  expect(props.onRegeneratePairingCode).toHaveBeenCalledTimes(1);
  expect(document.querySelector("[role='dialog']")).toBeNull();
});

test("card Edit opens allowed numbers for the selected profile", () => {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });

  queryClient.setQueryData(
    [...queryKeys.whatsapp.settings, null, "profile-a"],
    {
      allowedPhoneDetails: {},
      allowedPhones: ["62812345678"],
      allowUnpairedGroupMembers: false,
      configured: true,
      pairedJid: "62812345678@s.whatsapp.net",
      profileId: "profile-a",
      requireGroupMention: true,
    }
  );
  queryClient.setQueryData([...queryKeys.systemStatus, null, "profile-a"], {
    whatsappWorker: { connected: true, paired: true, running: true },
  });
  queryClient.setQueryData(
    [...queryKeys.whatsapp.conversations, null, "profile-a"],
    { conversations: [], truncated: false }
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await queryClient.cancelQueries();
    await act(async () => {
      root.unmount();
    });
    container.remove();
    queryClient.clear();
  });
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={authContextForTest(null)}>
          <ChannelProfileContext.Provider value="profile-a">
            <WhatsAppSettingsCard embedded />
          </ChannelProfileContext.Provider>
        </AuthContext.Provider>
      </QueryClientProvider>
    )
  );
  act(() => button(container, "Edit").click());
  const dialog = document.querySelector("[role='dialog']");
  expect(dialog).not.toBeNull();
  expect(dialog?.textContent).toContain("+62812345678");
});

test("setup starts the existing WhatsApp worker", async () => {
  const api = client.forOrg(null);
  const scope = spyOn(client, "forOrg").mockReturnValue(api);
  cleanups.push(() => scope.mockRestore());

  const start = spyOn(api, "startWorker").mockResolvedValue({
    ok: true,
  });

  cleanups.push(() => start.mockRestore());

  const { container } = renderCard({
    connected: false,
    paired: false,
    running: false,
    worker: { process: { managed: true } },
  });

  await act(async () => {
    button(container, "Start connection").click();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(start).toHaveBeenCalledWith("whatsapp", undefined);
});

test("first connection uses the existing save handler", () => {
  const { container, props } = renderCard({
    canSave: true,
    configured: false,
    connected: false,
    paired: false,
    running: false,
  });

  act(() => button(container, "Connect WhatsApp").click());
  expect(props.onSave).toHaveBeenCalledTimes(1);
});

test("rejected link shows the error and scans again without a QR code", () => {
  const { container, props } = renderCard({
    linkError: "This channel account is already in use by another agent.",
    paired: false,
    qrCode: "stale-qr",
    showQr: false,
  });

  expect(container.querySelector(`${LINK_CARD} [role='alert']`)).not.toBeNull();
  expect(
    container.querySelector("ol[aria-label='Steps to connect WhatsApp']")
  ).toBeNull();
  act(() => button(container, "Scan with another number").click());
  expect(props.onReconnect).toHaveBeenCalledTimes(1);
});

test("a pending pairing code does not hide the QR code before linking", () => {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });

  queryClient.setQueryData(
    [...queryKeys.whatsapp.settings, null, "profile-a"],
    {
      allowedPhoneDetails: {},
      allowedPhones: [],
      allowUnpairedGroupMembers: false,
      configured: true,
      pairedJid: null,
      pairingCode: "12345678",
      profileId: "profile-a",
      requireGroupMention: true,
    }
  );
  queryClient.setQueryData([...queryKeys.systemStatus, null, "profile-a"], {
    whatsappWorker: {
      connected: false,
      paired: false,
      qrCode: "test-qr",
      running: true,
    },
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await queryClient.cancelQueries();
    await act(async () => {
      root.unmount();
    });
    container.remove();
    queryClient.clear();
  });
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={authContextForTest(null)}>
          <ChannelProfileContext.Provider value="profile-a">
            <WhatsAppSettingsCard embedded />
          </ChannelProfileContext.Provider>
        </AuthContext.Provider>
      </QueryClientProvider>
    )
  );

  expect(
    container.querySelector("ol[aria-label='Steps to connect WhatsApp']")
  ).not.toBeNull();
});

test("rejected link names the agent and org that hold the number", () => {
  const { container } = renderCard({
    linkError: "This channel account is already in use by another agent.",
    linkOwner: { agentName: "Sales Bot", orgName: "Org B" },
    paired: false,
  });

  const names = Array.from(
    container.querySelectorAll(`${LINK_CARD} [role='alert'] strong`),
    (item) => item.textContent
  );

  expect(names).toEqual(["Sales Bot", "Org B"]);
});

test("a refused link raises an alert and offers no new scan", () => {
  const { container } = renderCard({
    awaitingQr: true,
    connected: false,
    paired: false,
    worker: { connectionRefused: true, process: { managed: false } },
  });

  expect(container.querySelector(`${LINK_CARD} [role='alert']`)).not.toBeNull();
  expect(container.querySelector(`${LINK_CARD} button`)).toBeNull();
});

test("a linked number raises an alert while WhatsApp refuses it", () => {
  const { container } = renderCard({
    connected: false,
    worker: { connectionRefused: true, process: { managed: false } },
  });

  expect(container.querySelector("[role='alert']")).not.toBeNull();
});

test("a QR code replaces the refused alert", () => {
  const { container } = renderCard({
    connected: false,
    paired: false,
    qrCode: "fresh-qr",
    showQr: true,
    worker: { connectionRefused: true, process: { managed: false } },
  });

  expect(container.querySelector("[role='alert']")).toBeNull();
});
