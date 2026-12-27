// SPDX-License-Identifier: Elastic-2.0
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import type {
  CustomOrgRole,
  OrgMemberSummary,
  UserOrgSummary,
} from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { OrgMembersCard } from "@/components/settings/OrgMembersCard";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { client } from "@/lib/client";

const NOW = "2026-10-01T00:00:00Z";

const auditor: CustomOrgRole = {
  id: "role_auditor",
  name: "Auditor",
  permissions: ["audit.read"],
};

const scheduler: CustomOrgRole = {
  id: "role_scheduler",
  name: "Scheduler",
  permissions: ["automations.manage"],
};

const person = (
  userId: string,
  values: Partial<OrgMemberSummary> = {}
): OrgMemberSummary => ({
  createdAt: NOW,
  customRole: null,
  disabledAt: null,
  email: `${userId}@example.com`,
  name: userId,
  phone: null,
  role: "member",
  userId,
  ...values,
});

const members = [
  person("boss", { role: "admin" }),
  person("ana", { customRole: auditor }),
  person("sam", { customRole: scheduler }),
];

let container: HTMLDivElement;

let root: Root;

let queryClient: QueryClient;

let restore: Array<{ mockRestore(): void }>;

const roles = [
  auditor,
  scheduler,
  { ...scheduler, id: "role_free", name: "Free" },
];

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  restore = [
    spyOn(client, "listOrgMembers").mockResolvedValue({ members }),
    spyOn(client, "listOrgRoles").mockResolvedValue({
      licensed: true,
      roles,
    }),
    spyOn(client, "listOrgInvites").mockResolvedValue({ invites: [] }),
    spyOn(client, "listOrgJoinRequests").mockResolvedValue({ requests: [] }),
  ];
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();

  for (const spy of restore) {
    spy.mockRestore();
  }
});

async function render(
  access: Partial<UserOrgSummary>,
  isPlatformAdmin = false
) {
  const org: UserOrgSummary = {
    createdAt: NOW,
    id: "org_a",
    name: "Acme",
    role: "admin",
    slug: "acme",
    updatedAt: NOW,
    ...access,
  };

  const auth: AuthContextValue = {
    activeOrg: org,
    archiveOrg: mock(),
    createOrg: mock(),
    isAuthenticated: true,
    isLoading: false,
    login: mock(),
    logout: mock(),
    orgs: [org],
    platformOrgs: [],
    platformOrgsError: false,
    refreshPlatformOrgs: mock(),
    refreshSession: mock(),
    setup: mock(),
    switchOrg: mock(),
    updateOrg: mock(),
    user: { email: "me@example.com", id: "me", isPlatformAdmin },
  };

  await act(async () =>
    root.render(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <AuthContext.Provider value={auth}>
            <OrgMembersCard />
          </AuthContext.Provider>
        </QueryClientProvider>
      </MemoryRouter>
    )
  );
  await settle();
}

/** Waits until every request has answered and React has drawn the answers. */
const settle = async () => {
  const deadline = Date.now() + 2000;
  let quietTicks = 0;

  while (quietTicks < 5) {
    if (Date.now() > deadline) {
      throw new Error("Requests did not finish");
    }

    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
    quietTicks =
      queryClient.isFetching() + queryClient.isMutating() > 0
        ? 0
        : quietTicks + 1;
  }
};

function button(name: string): HTMLButtonElement {
  const found = [
    ...document.body.querySelectorAll<HTMLElement>("button,[role=menuitem]"),
  ].find(
    (entry) =>
      entry.getAttribute("aria-label") === name ||
      entry.textContent?.trim() === name
  );

  if (!found) {
    throw new Error(`No button ${name}`);
  }

  // SAFETY: Menu items take the same click as buttons here.
  return found as HTMLButtonElement;
}

/** The button may show a moment after the requests end, such as in a menu. */
async function waitForButton(name: string) {
  const deadline = Date.now() + 2000;

  while (Date.now() < deadline) {
    try {
      return button(name);
    } catch {
      await settle();
    }
  }

  return button(name);
}

async function click(name: string) {
  const target = await waitForButton(name);
  await act(async () => target.click());
  await settle();
}

async function type(value: string) {
  const input = document.body.querySelector<HTMLInputElement>(
    "[role=dialog] input:not([type=radio])"
  )!;

  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!.call(input, value);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}

async function openMenu(name: string) {
  const trigger = await waitForButton(`Actions for ${name}`);
  await act(async () => {
    trigger.dispatchEvent(
      new window.MouseEvent("mousedown", { bubbles: true, button: 0 })
    );
    trigger.click();
  });
  await settle();
}

test("an admin makes a role from the switches they turn on", async () => {
  const create = spyOn(client, "createOrgRole").mockResolvedValue({
    role: auditor,
  });

  restore.push(create);
  await render({ role: "admin" });
  await click("Roles");

  expect(
    [...container.querySelectorAll("tbody tr")].map(
      (row) => row.querySelector("p")?.textContent
    )
  ).toEqual(["Admin", "Member", "Auditor", "Scheduler", "Free"]);
  expect(() => button("Actions for Member")).toThrow();

  await click("New role");

  await type(" Reader ");
  await click("Create agents");
  await click("Connect accounts");
  await click("Audit and usage");
  await click("Save");

  expect(create).toHaveBeenCalledWith("org_a", {
    name: "Reader",
    permissions: ["automations.manage", "audit.read"],
  });
});

test("a role someone has cannot be deleted, a free one can", async () => {
  const remove = spyOn(client, "deleteOrgRole").mockResolvedValue();
  restore.push(remove);
  await render({ role: "admin" });
  await click("Roles");
  await openMenu("Auditor");
  await click("Delete Auditor");
  expect(document.body.textContent).toContain("ana@example.com");
  expect(button("Delete").disabled).toBe(true);
  await click("Cancel");

  await openMenu("Free");
  await click("Delete Free");
  await click("Delete");
  expect(remove).toHaveBeenCalledWith("org_a", "role_free");
});

test("a person who manages people sees only what they may give or change", async () => {
  const invite = spyOn(client, "inviteOrgMember").mockResolvedValue({
    delivered: true,
    invite: {
      createdAt: NOW,
      email: "new@example.com",
      expiresAt: NOW,
      id: "invite_a",
      orgId: "org_a",
      role: "member",
    },
    token: null,
  });

  restore.push(invite);
  await render({
    customRole: { id: "role_hr", name: "HR" },
    permissions: ["members.manage", "automations.manage"],
    role: "member",
  });

  expect(() => button("Roles")).toThrow();
  expect(() => button("Settings")).toThrow();
  expect(() => button("Actions for boss")).toThrow();
  expect(() => button("Actions for ana")).toThrow();
  expect(button("Actions for sam")).toBeDefined();

  await click("Invite by email");

  const choices = [
    ...document.body.querySelectorAll<HTMLInputElement>("input[type=radio]"),
  ];

  expect(choices.map((choice) => choice.value)).toEqual([
    "role_scheduler",
    "role_free",
  ]);
});

const licenseLink = () =>
  container.querySelector<HTMLAnchorElement>('a[href^="mailto:"]');

test("without a license an org admin sees locked roles and where to get one", async () => {
  restore.push(
    spyOn(client, "listOrgRoles").mockResolvedValue({
      licensed: false,
      roles: [],
    })
  );
  await render({ role: "admin" });
  await click("Roles");

  expect(licenseLink()?.href).toContain("contact@withnakama.com");
  expect(() => button("New role")).toThrow();
  // The key covers the whole install, so only a platform admin enters it.
  expect(() => button("Enter key")).toThrow();
});

test("a platform admin enters a key and the roles open", async () => {
  let licensed = false;

  const save = spyOn(client, "saveLicense").mockImplementation(async () => {
    licensed = true;

    return { customer: "Acme", expiresAt: NOW };
  });

  restore.push(
    save,
    spyOn(client, "listOrgRoles").mockImplementation(async () => ({
      licensed,
      roles: [],
    }))
  );
  await render({ role: "admin" }, true);
  await click("Roles");
  await click("Enter key");
  await type(" my.key ");
  await click("Save");

  expect(save).toHaveBeenCalledWith({ key: "my.key" });
  expect(await waitForButton("New role")).toBeDefined();
  expect(licenseLink()).toBeNull();
});

test("without a license an admin can only delete roles and move people off them", async () => {
  restore.push(
    spyOn(client, "listOrgRoles").mockResolvedValue({ licensed: false, roles })
  );
  await render({ role: "admin" });
  await click("Roles");

  expect(() => button("New role")).toThrow();
  await openMenu("Free");
  expect(button("Delete Free")).toBeDefined();
  expect(() => button("Edit Free")).toThrow();
  await click("Delete Free");
  await click("Cancel");

  await click("Members");
  await openMenu("ana");
  await click("Edit ana");

  expect(
    [
      ...document.body.querySelectorAll<HTMLInputElement>("input[type=radio]"),
    ].map((choice) => choice.value)
  ).toEqual(["admin", "member", "role_auditor"]);
});
