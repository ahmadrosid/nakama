import { afterEach, expect, spyOn, test } from "bun:test";
import type {
  LocalPluginPreviewResponse,
  OrgPluginDetail,
} from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { client } from "@/lib/client";
import { PluginsPage } from "./PluginsPage";
import { LocalPluginInstaller } from "./plugins/local-plugin-installer";

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup();
  }
});

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

async function openDraft() {
  const button = [...document.querySelectorAll("button")].find(
    (item) => item.textContent === "Install from folder"
  );

  await act(async () => button?.click());
  await settle();
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[aria-label="Agent"]')?.click()
  );
  await settle();
  await act(async () =>
    document.querySelector<HTMLElement>('[role="option"]')?.click()
  );

  const input = document.querySelector<HTMLInputElement>(
    '[aria-label="Draft ID"]'
  )!;

  await act(async () => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(input),
      "value"
    )!.set!.call(input, "notes");
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await settle();
}

function preview(): LocalPluginPreviewResponse {
  return {
    contributions: {
      actionKeys: ["list"],
      hasDatabase: false,
      hasUi: false,
      skillKeys: [],
    },
    digest: "a".repeat(64),
    draft: { draftId: "notes", orgId: "org-a", profileId: "super" },
    expectedRevision: null,
    files: [{ path: "actions/list.js", size: 40 }],
    integrity: "local",
    manifest: {
      actions: [
        {
          access: "member",
          description: "List",
          effect: "read",
          entry: "actions/list.js",
          exposeAsTool: true,
          inputSchema: { type: "object" },
          key: "list",
        },
      ],
      apiVersion: 1,
      author: "Test",
      description: "Notes",
      id: "notes",
      license: "MIT",
      minNakamaVersion: "0.1.0",
      name: "Notes",
      skills: [],
      version: "1.0.0+dev.abcdef",
    },
  };
}

async function mount() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  // SAFETY: This component reads only ID, name, and Super Nakama status from profile fixtures.
  const profiles = spyOn(client, "listProfiles").mockResolvedValue({
    profiles: [{ id: "super", isSuper: true, name: "Super Nakama" }],
  } as Awaited<ReturnType<typeof client.listProfiles>>);

  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
    profiles.mockRestore();
    queryClient.clear();
  });

  async function render(orgId: string) {
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <LocalPluginInstaller key={orgId} orgId={orgId} />
        </QueryClientProvider>
      )
    );
  }

  await render("org-a");

  return { queryClient, render };
}

test("local review pins approval, escapes code, and invalidates the installed organization", async () => {
  const previewCall = spyOn(client, "previewLocalPlugin").mockResolvedValue(
    preview()
  );

  const fileCall = spyOn(client, "readLocalPluginFile").mockResolvedValue({
    content: btoa("</pre><script>window.executed=true</script>"),
    encoding: "base64",
    nextOffset: null,
    path: "actions/list.js",
  });

  // SAFETY: The component uses successful completion, not installation fields, from this fixture.
  const installCall = spyOn(client, "installLocalPlugin").mockResolvedValue({
    install: { lifecycleState: "disabled" },
  } as never);

  cleanups.push(() => {
    previewCall.mockRestore();
    fileCall.mockRestore();
    installCall.mockRestore();
  });
  const { queryClient } = await mount();
  const invalidation = spyOn(queryClient, "invalidateQueries");
  await openDraft();
  await act(async () =>
    [...document.querySelectorAll("button")]
      .find((item) => item.textContent === "Preview draft")
      ?.click()
  );
  await settle();
  expect(previewCall).toHaveBeenCalledWith({
    draftId: "notes",
    orgId: "org-a",
    profileId: "super",
  });

  const confirm = () =>
    [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Confirm installation"
    );

  expect(confirm()?.disabled).toBe(false);
  await act(async () =>
    [...document.querySelectorAll("button")]
      .find((item) => item.textContent?.includes("actions/list.js"))
      ?.click()
  );
  await settle();
  expect(document.querySelector("script")).toBeNull();
  expect(document.body.textContent).toContain("window.executed=true");
  expect(confirm()?.disabled).toBe(false);
  await act(async () => confirm()?.click());
  await settle();
  expect(installCall).toHaveBeenCalledWith({
    ...preview().draft,
    expectedDigest: preview().digest,
    expectedRevision: null,
  });
  expect(invalidation).toHaveBeenCalled();
});

test("changing organization removes a pending draft review and cannot confirm its late response", async () => {
  let resolvePreview!: (value: LocalPluginPreviewResponse) => void;

  const previewCall = spyOn(client, "previewLocalPlugin").mockImplementation(
    () =>
      new Promise((resolve) => {
        resolvePreview = resolve;
      })
  );

  const installCall = spyOn(client, "installLocalPlugin");
  cleanups.push(() => {
    previewCall.mockRestore();
    installCall.mockRestore();
  });
  const { render } = await mount();
  await openDraft();
  await act(async () =>
    [...document.querySelectorAll("button")]
      .find((item) => item.textContent === "Preview draft")
      ?.click()
  );
  await render("org-b");
  await act(async () => resolvePreview(preview()));
  await settle();
  expect(document.body.textContent).not.toContain("Confirm installation");
  expect(installCall).not.toHaveBeenCalled();
});

test("a cancelled preview cannot clear a newer preview's loading state", async () => {
  const responses: Array<(value: LocalPluginPreviewResponse) => void> = [];

  const previewCall = spyOn(client, "previewLocalPlugin").mockImplementation(
    () => new Promise((resolve) => responses.push(resolve))
  );

  cleanups.push(() => previewCall.mockRestore());
  await mount();
  await openDraft();

  const button = (label: string) =>
    [...document.querySelectorAll("button")].find(
      (item) => item.textContent === label
    );

  await act(async () => button("Preview draft")?.click());
  await act(async () => button("Close")?.click());
  await settle();
  await act(async () => button("Install from folder")?.click());
  await settle();
  await act(async () => button("Preview draft")?.click());
  expect(previewCall).toHaveBeenCalledTimes(2);
  await act(async () => responses[0]!(preview()));
  await settle();
  expect(button("Preview draft")?.disabled).toBe(true);
  expect(button("Confirm installation")).toBeUndefined();
  await act(async () => responses[1]!(preview()));
  await settle();
  expect(button("Preview draft")?.disabled).toBe(false);
  expect(button("Confirm installation")?.disabled).toBe(false);
});

for (const stage of ["preview", "file", "install"]) {
  test(`failed local ${stage} clears loading and requires a fresh review`, async () => {
    const previewCall = spyOn(client, "previewLocalPlugin").mockResolvedValue(
      preview()
    );

    const fileCall = spyOn(client, "readLocalPluginFile").mockResolvedValue({
      content: btoa("export {}"),
      encoding: "base64",
      nextOffset: null,
      path: "actions/list.js",
    });

    const installCall = spyOn(client, "installLocalPlugin").mockRejectedValue(
      new Error("stale approval")
    );

    if (stage === "preview") {
      previewCall.mockRejectedValueOnce(new Error("missing draft"));
    } else if (stage === "file") {
      fileCall.mockRejectedValueOnce(new Error("changed draft"));
    }

    cleanups.push(() => {
      previewCall.mockRestore();
      fileCall.mockRestore();
      installCall.mockRestore();
    });
    await mount();
    await openDraft();

    const button = (label: string) =>
      [...document.querySelectorAll("button")].find(
        (item) => item.textContent === label
      );

    await act(async () => button("Preview draft")?.click());
    await settle();

    if (stage !== "preview") {
      await act(async () =>
        [...document.querySelectorAll("button")]
          .find((item) => item.textContent?.includes("actions/list.js"))
          ?.click()
      );
      await settle();
    }

    if (stage === "install") {
      await act(async () => button("Confirm installation")?.click());
      await settle();
    }

    expect(button("Preview draft")?.disabled).toBe(false);
    expect(button("Confirm installation")).toBeUndefined();
    await act(async () => button("Preview draft")?.click());
    await settle();
    expect(button("Confirm installation")?.disabled).toBe(false);
  });
}

test("a chat draft opens straight into review for that draft", async () => {
  const previewCall = spyOn(client, "previewLocalPlugin").mockResolvedValue(
    preview()
  );

  const profiles = spyOn(client, "listProfiles");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const queryClient = new QueryClient();

  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
    previewCall.mockRestore();
    profiles.mockRestore();
    queryClient.clear();
  });

  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <LocalPluginInstaller
          draft={{ draftId: "notes", profileId: "super" }}
          orgId="org-a"
        />
      </QueryClientProvider>
    )
  );
  await act(async () =>
    [...document.querySelectorAll("button")]
      .find((item) => item.textContent === "Review and install")
      ?.click()
  );
  await settle();

  expect(previewCall).toHaveBeenCalledWith({
    draftId: "notes",
    orgId: "org-a",
    profileId: "super",
  });
  expect(profiles).not.toHaveBeenCalled();
  expect(document.querySelector('[aria-label="Draft ID"]')).toBeNull();
  expect(document.body.textContent).toContain("actions/list.js");
});

test("draft review lists code that runs before source and config", async () => {
  const previewCall = spyOn(client, "previewLocalPlugin").mockResolvedValue({
    ...preview(),
    files: [
      { path: "nakama.plugin.json", size: 700 },
      { path: "src/list.js", size: 90 },
      { path: "actions/list.js", size: 40 },
    ],
  });

  const fileCall = spyOn(client, "readLocalPluginFile").mockResolvedValue({
    content: btoa("export {}"),
    encoding: "base64",
    nextOffset: null,
    path: "actions/list.js",
  });

  cleanups.push(() => {
    previewCall.mockRestore();
    fileCall.mockRestore();
  });
  await mount();
  await openDraft();
  await act(async () =>
    [...document.querySelectorAll("button")]
      .find((item) => item.textContent === "Preview draft")
      ?.click()
  );
  await settle();

  const order = [
    ...document.querySelectorAll("li > button[aria-expanded]"),
  ].map((item) => item.textContent ?? "");

  expect(order.map((text) => text.split(/\s/)[0])).toEqual([
    "actions/list.js40",
    "src/list.js90",
    "nakama.plugin.json700",
  ]);
  expect(document.body.textContent).toContain("0 of 3 read");

  await act(async () =>
    document
      .querySelector<HTMLButtonElement>("li > button[aria-expanded]")
      ?.click()
  );
  await settle();

  expect(
    document.querySelector('[aria-label="actions/list.js"]')
  ).not.toBeNull();
  expect(document.body.textContent).toContain("1 of 3 read");
});

const retainedWorkflows: OrgPluginDetail = {
  actions: [],
  availableVersions: [],
  databaseGeneration: "gen-1",
  description: "Workflows",
  installed: true,
  lastLifecycleError: null,
  lifecycleState: "retained",
  name: "Workflows",
  pendingOperation: null,
  pluginId: "workflows",
  revision: 4,
  selectedVersion: "1.0.0",
  ui: null,
  updatedAt: "",
};

for (const path of ["/settings/plugins", "/settings/plugins/workflows"]) {
  test(`a removed built-in plugin can be added again from ${path}`, async () => {
    const spies = [
      spyOn(client, "listOrgPlugins").mockResolvedValue({
        plugins: [retainedWorkflows],
      }),
      spyOn(client, "listOfficialPlugins").mockResolvedValue({
        plugins: [
          {
            description: "Workflows",
            id: "workflows",
            name: "Workflows",
            version: "1.0.0",
          },
        ],
      }),
    ];

    // SAFETY: The page reads only the call itself, not the response body.
    const install = spyOn(client, "installOfficialPlugin").mockResolvedValue(
      {} as Awaited<ReturnType<typeof client.installOfficialPlugin>>
    );

    const reinstall = spyOn(client, "reinstallOfficialPlugin");

    // SAFETY: The page reads only the active org, its role, and the user.
    const auth = {
      activeOrg: {
        createdAt: "",
        id: "org-a",
        name: "A",
        role: "admin",
        slug: "a",
        updatedAt: "",
      },
      user: { email: "admin@example.com", id: "admin", isPlatformAdmin: false },
    } as AuthContextValue;

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();

      for (const spy of [...spies, install, reinstall]) {
        spy.mockRestore();
      }
    });

    await act(async () =>
      root.render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <AuthContext.Provider value={auth}>
            <MemoryRouter initialEntries={[path]}>
              <Routes>
                <Route element={<PluginsPage />} path="/settings/plugins" />
                <Route
                  element={<PluginsPage />}
                  path="/settings/plugins/:pluginId"
                />
              </Routes>
            </MemoryRouter>
          </AuthContext.Provider>
        </QueryClientProvider>
      )
    );
    await settle();

    async function openMenu() {
      await act(async () =>
        document
          .querySelector<HTMLButtonElement>(
            '[aria-label="Actions for Workflows"]'
          )
          ?.click()
      );
      await settle();

      // Links leave the page; only buttons run plugin actions.
      return [
        ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
      ].filter((item) => item.tagName !== "A");
    }

    let items = await openMenu();
    const itemCount = items.length;

    expect(itemCount).toBeGreaterThan(0);

    // No menu action may call reinstall: the server rejects it for retained.
    for (let index = 0; index < itemCount; index++) {
      if (index > 0) {
        items = await openMenu();
      }

      await act(async () => items[index]?.click());
      await settle();
    }

    expect(reinstall).not.toHaveBeenCalled();

    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('[aria-label="Add Workflows"]')
        ?.click()
    );
    await settle();

    const confirm = [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[role="alertdialog"] button, [role="dialog"] button'
      ),
    ].find((item) => item.textContent === "Add");

    await act(async () => confirm?.click());
    await settle();

    expect(install).toHaveBeenCalledWith("workflows", "org-a");
    expect(reinstall).not.toHaveBeenCalled();
  });
}

for (const isPlatformAdmin of [true, false]) {
  test(`the Add menu link opens the npm dialog on the Plugins page: platform admin ${isPlatformAdmin}`, async () => {
    const spies = [
      spyOn(client, "listOrgPlugins").mockResolvedValue({
        plugins: [retainedWorkflows],
      }),
      spyOn(client, "listOfficialPlugins").mockResolvedValue({ plugins: [] }),
    ];

    // SAFETY: The page reads only the active org, its role, and the user.
    const auth = {
      activeOrg: {
        createdAt: "",
        id: "org-a",
        name: "A",
        role: "admin",
        slug: "a",
        updatedAt: "",
      },
      user: { email: "admin@example.com", id: "admin", isPlatformAdmin },
    } as AuthContextValue;

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();

      for (const spy of spies) {
        spy.mockRestore();
      }
    });

    await act(async () =>
      root.render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <AuthContext.Provider value={auth}>
            <MemoryRouter initialEntries={["/settings/plugins?add=npm"]}>
              <Routes>
                <Route element={<PluginsPage />} path="/settings/plugins" />
              </Routes>
            </MemoryRouter>
          </AuthContext.Provider>
        </QueryClientProvider>
      )
    );
    await settle();
    await settle();

    expect(document.body.querySelector('[role="dialog"]') !== null).toBe(
      isPlatformAdmin
    );
  });
}

test("Export downloads the version the organization runs", async () => {
  const release = {
    createdAt: "",
    digest: "a".repeat(64),
    manifest: preview().manifest,
    pluginId: "notes",
    source: "local" as const,
  };

  const exportRelease = spyOn(client, "exportPluginRelease").mockResolvedValue({
    data: new Blob(["archive"]),
    filename: "notes-1.0.0.tgz",
  });

  let downloaded = "";

  const spies = [
    exportRelease,
    spyOn(client, "listOrgPlugins").mockResolvedValue({
      plugins: [
        {
          ...retainedWorkflows,
          lifecycleState: "enabled",
          name: "Notes",
          pluginId: "notes",
          selectedVersion: "1.0.0+dev.aaaaaaaaaaaa",
        },
      ],
    }),
    spyOn(client, "listOfficialPlugins").mockResolvedValue({ plugins: [] }),
    spyOn(client, "listPluginUpdates").mockResolvedValue({ updates: [] }),
    spyOn(client, "listPluginReleases").mockResolvedValue({
      releases: [
        { ...release, version: "1.0.0+dev.aaaaaaaaaaaa" },
        { ...release, version: "1.0.0+dev.bbbbbbbbbbbb" },
      ],
    }),
    spyOn(window.HTMLAnchorElement.prototype, "click").mockImplementation(
      function (this: HTMLAnchorElement) {
        downloaded = this.download;
      }
    ),
  ];

  // SAFETY: The page reads only the active org, its role, and the user.
  const auth = {
    activeOrg: {
      createdAt: "",
      id: "org-a",
      name: "A",
      role: "admin",
      slug: "a",
      updatedAt: "",
    },
    user: { email: "admin@example.com", id: "admin", isPlatformAdmin: true },
  } as AuthContextValue;

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();

    for (const spy of spies) {
      spy.mockRestore();
    }
  });

  await act(async () =>
    root.render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <AuthContext.Provider value={auth}>
          <MemoryRouter>
            <PluginsPage />
          </MemoryRouter>
        </AuthContext.Provider>
      </QueryClientProvider>
    )
  );
  await settle();

  async function chooseExport() {
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('[aria-label="Actions for Notes"]')
        ?.click()
    );
    await settle();
    await act(async () =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((item) => item.textContent === "Export")
        ?.click()
    );
    await settle();
  }

  await chooseExport();
  expect(exportRelease).toHaveBeenCalledWith("notes", "1.0.0+dev.aaaaaaaaaaaa");
  expect(downloaded).toBe("notes-1.0.0.tgz");

  exportRelease.mockRejectedValueOnce(new Error("package_unavailable"));
  await chooseExport();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "package_unavailable"
  );
});

test("draft review shows a logo as an image, not as text", async () => {
  const previewCall = spyOn(client, "previewLocalPlugin").mockResolvedValue({
    ...preview(),
    files: [{ path: "logo.png", size: 3 }],
  });

  const fileCall = spyOn(client, "readLocalPluginFile").mockResolvedValue({
    content: btoa("png"),
    encoding: "base64",
    nextOffset: null,
    path: "logo.png",
  });

  cleanups.push(() => {
    previewCall.mockRestore();
    fileCall.mockRestore();
  });
  await mount();
  await openDraft();

  for (const label of ["Preview draft", "logo.png"]) {
    await act(async () =>
      [...document.querySelectorAll("button")]
        .find((item) => item.textContent?.includes(label))
        ?.click()
    );
    await settle();
  }

  const image = document.querySelector<HTMLImageElement>('img[alt="logo.png"]');

  expect(image?.src).toStartWith("blob:");
  expect(document.querySelector('pre[aria-label="logo.png"]')).toBeNull();
});
