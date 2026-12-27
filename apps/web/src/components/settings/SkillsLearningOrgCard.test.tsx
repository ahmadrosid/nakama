import { expect, mock, spyOn, test } from "bun:test";
import type { OrgPermission, UserOrgSummary } from "@nakama/core/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { client } from "@/lib/client";
import { OrgMemberInviteForm } from "./org-member-dialogs";
import { SkillsLearningOrgCard } from "./SkillsLearningOrgCard";

async function render(permissions: OrgPermission[], page: React.ReactNode) {
  const org: UserOrgSummary = {
    createdAt: "2026-10-01T00:00:00Z",
    id: "org_a",
    name: "Acme",
    permissions,
    role: "member",
    slug: "acme",
    updatedAt: "2026-10-01T00:00:00Z",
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
    user: { email: "me@example.com", id: "me" },
  };

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  await act(async () =>
    root.render(
      <MemoryRouter>
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <AuthContext.Provider value={auth}>{page}</AuthContext.Provider>
        </QueryClientProvider>
      </MemoryRouter>
    )
  );
  // Effects start the requests; a second act draws their answers.
  await act(async () => Bun.sleep(50));

  return {
    close: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
    container,
  };
}

test("skills.review sees proposals and the clean-up run, without the admin switches", async () => {
  const spies = [
    spyOn(client, "listSkillProposals").mockResolvedValue({
      pendingCount: 0,
      proposals: [],
    }),
    spyOn(client, "getOrgSkillCuratorLatest").mockResolvedValue({
      lastRunAt: null,
      result: null,
    }),
    spyOn(client, "listProfiles").mockResolvedValue({ profiles: [] }),
  ];

  try {
    const reviewer = await render(["skills.review"], <SkillsLearningOrgCard />);

    const buttons = [...reviewer.container.querySelectorAll("button")].map(
      (button) => button.textContent
    );

    expect(spies[0]).toHaveBeenCalled();
    expect(buttons).toContain("Run now");
    expect(
      reviewer.container.querySelectorAll('[role="switch"], [role="radio"]')
    ).toHaveLength(0);
    await reviewer.close();

    const plain = await render([], <SkillsLearningOrgCard />);
    expect(plain.container.childElementCount).toBe(0);
    await plain.close();
  } finally {
    for (const spy of spies) {
      spy.mockRestore();
    }
  }
});

test("the invite form does not call email unset when the settings are refused", async () => {
  const settings = spyOn(client, "getEmailSettings");

  const form = (
    <OrgMemberInviteForm
      formError={null}
      inviteEmail=""
      inviteRole="member"
      onCancel={mock()}
      onInviteEmailChange={mock()}
      onInviteRoleChange={mock()}
      onSubmit={mock()}
      orgId="org_a"
      pending={false}
    />
  );

  const roles = spyOn(client, "listOrgRoles").mockResolvedValue({
    licensed: true,
    roles: [],
  });

  try {
    for (const [refused, links] of [
      [true, 0],
      [false, 1],
    ] as const) {
      if (refused) {
        settings.mockRejectedValue(new Error("Forbidden"));
      } else {
        // SAFETY: The form reads only this field.
        settings.mockResolvedValue({ configured: false } as never);
      }

      const page = await render(["members.manage"], form);
      expect(
        page.container.querySelectorAll('a[href="/settings/tools"]')
      ).toHaveLength(links);
      await page.close();
    }
  } finally {
    settings.mockRestore();
    roles.mockRestore();
  }
});
