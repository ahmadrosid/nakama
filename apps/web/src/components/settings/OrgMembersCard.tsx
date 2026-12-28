import type {
  OrgMemberSummary,
  UpdateOrgMemberRequest,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { Card, CardContent } from "@nakama/ui/card";
import { Input } from "@nakama/ui/input";
import { Spinner } from "@nakama/ui/spinner";
import { Switch } from "@nakama/ui/switch";
import { toast } from "@nakama/ui/toast";
import { Cancel01Icon } from "hugeicons-react";
import { useReducer, useState } from "react";
import {
  type OrgMemberAddCredentials,
  OrgMemberAddDialog,
  OrgMemberEditDialog,
  OrgMemberRemoveDialog,
} from "@/components/settings/org-member-dialogs";
import {
  OrgIdRow,
  OrgMembersActions,
  OrgMembersSecretBanner,
} from "@/components/settings/org-members-card-header";
import { OrgMembersTable } from "@/components/settings/org-members-table";
import { updateOrgFlag } from "@/components/settings/update-org-flag";
import type { AuthContextValue } from "@/context/auth-context-shared";
import { useAuth } from "@/context/use-auth";
import { OrgRolesPanel, useCanCreateRoles } from "@/ee/OrgRolesPanel";
import {
  useAddOrgMember,
  useInviteOrgMember,
  useOrgInvites,
  useOrgJoinRequests,
  useOrgMembers,
  useRemoveOrgMember,
  useReviewOrgJoinRequest,
  useRevokeOrgInvite,
  useSetOrgMemberDisabled,
  useUpdateOrgMember,
} from "@/hooks/use-org-members";
import { formatError } from "@/lib/client";
import {
  canGiveRole,
  choiceAssignment,
  hasOrgPermission,
  roleChoice,
  roleName,
} from "@/lib/org-roles";

type OrgMembersTab = "members" | "roles" | "settings";

type OrgMembersState = {
  inviteOpen: boolean;
  addOpen: boolean;
  editOpen: boolean;
  editingMember: OrgMemberSummary | null;
  removingMember: OrgMemberSummary | null;
  inviteEmail: string;
  inviteRole: string;
  addName: string;
  addEmail: string;
  addPhone: string;
  addRole: string;
  editName: string;
  editPhone: string;
  editRole: string;
  editAllTeams: boolean;
  formError: string | null;
  secretHint: string | null;
  secretValue: string | null;
  addCredentials: OrgMemberAddCredentials | null;
  addCopyHint: string | null;
};

const initialOrgMembersState: OrgMembersState = {
  addCopyHint: null,
  addCredentials: null,
  addEmail: "",
  addName: "",
  addOpen: false,
  addPhone: "",
  addRole: "member",
  editAllTeams: false,
  editingMember: null,
  editName: "",
  editOpen: false,
  editPhone: "",
  editRole: "member",
  formError: null,
  inviteEmail: "",
  inviteOpen: false,
  inviteRole: "member",
  removingMember: null,
  secretHint: null,
  secretValue: null,
};

type OrgMembersAction =
  | { type: "reset-invite" }
  | { type: "reset-add" }
  | { type: "reset-edit" }
  | { type: "clear-secrets" }
  | { type: "patch"; values: Partial<OrgMembersState> }
  | { type: "open-edit"; member: OrgMemberSummary };

function orgMembersReducer(
  state: OrgMembersState,
  action: OrgMembersAction
): OrgMembersState {
  switch (action.type) {
    case "reset-invite":
      return {
        ...state,
        formError: null,
        inviteEmail: "",
        inviteRole: "member",
      };
    case "reset-add":
      return {
        ...state,
        addCopyHint: null,
        addCredentials: null,
        addEmail: "",
        addName: "",
        addPhone: "",
        addRole: "member",
        formError: null,
      };
    case "reset-edit":
      return {
        ...state,
        editAllTeams: false,
        editingMember: null,
        editName: "",
        editPhone: "",
        editRole: "member",
        formError: null,
      };
    case "clear-secrets":
      return { ...state, secretHint: null, secretValue: null };
    case "open-edit":
      return {
        ...state,
        editAllTeams: action.member.allTeams === true,
        editingMember: action.member,
        editName: action.member.name ?? "",
        editOpen: true,
        editPhone: action.member.phone ?? "",
        editRole: roleChoice(action.member),
        formError: null,
      };
    case "patch":
      return { ...state, ...action.values };
    default:
      return state;
  }
}

function useOrgMemberActions(
  orgId: string,
  state: OrgMembersState,
  dispatch: React.Dispatch<OrgMembersAction>
) {
  const inviteMutation = useInviteOrgMember(orgId);
  const addMutation = useAddOrgMember(orgId);
  const updateMemberMutation = useUpdateOrgMember(orgId);
  const removeMutation = useRemoveOrgMember(orgId);

  async function copyWithHint(
    value: string,
    key: "secretHint" | "addCopyHint"
  ) {
    let hint = "Copied to clipboard.";

    try {
      await navigator.clipboard.writeText(value);
    } catch {
      hint = "Could not copy — select and copy manually.";
    }

    dispatch({ type: "patch", values: { [key]: hint } });
  }

  function handleInviteSubmit(event: React.FormEvent) {
    event.preventDefault();
    dispatch({ type: "patch", values: { formError: null } });
    dispatch({ type: "clear-secrets" });

    const email = state.inviteEmail.trim();

    if (!email) {
      dispatch({ type: "patch", values: { formError: "Email is required." } });

      return;
    }

    inviteMutation.mutate(
      { email, ...choiceAssignment(state.inviteRole) },
      {
        onError: (err) =>
          dispatch({ type: "patch", values: { formError: formatError(err) } }),
        onSuccess: (result) => {
          if (result.delivered) {
            toast(`Invitation sent to ${email}.`);
          }

          dispatch({
            type: "patch",
            values: {
              inviteOpen: false,
              secretHint: result.token
                ? "Email delivery failed. Share this invite token manually."
                : null,
              secretValue: result.token,
            },
          });
          dispatch({ type: "reset-invite" });
        },
      }
    );
  }

  function handleAddSubmit(event: React.FormEvent) {
    event.preventDefault();
    dispatch({ type: "patch", values: { addCopyHint: null, formError: null } });
    dispatch({ type: "clear-secrets" });

    const name = state.addName.trim();
    const email = state.addEmail.trim();
    const phone = state.addPhone.trim();

    if (!(name && email)) {
      dispatch({
        type: "patch",
        values: { formError: "Name and email are required." },
      });

      return;
    }

    addMutation.mutate(
      { email, name, phone, ...choiceAssignment(state.addRole) },
      {
        onError: (err) =>
          dispatch({ type: "patch", values: { formError: formatError(err) } }),
        onSuccess: (result) => {
          if (result.temporaryPassword) {
            dispatch({
              type: "patch",
              values: {
                addCopyHint: null,
                addCredentials: {
                  email: result.member.email,
                  temporaryPassword: result.temporaryPassword,
                },
                formError: null,
              },
            });

            return;
          }

          dispatch({ type: "patch", values: { addOpen: false } });
          dispatch({ type: "reset-add" });
        },
      }
    );
  }

  function handleEditSubmit(event: React.FormEvent) {
    event.preventDefault();

    if (!state.editingMember) {
      return;
    }

    dispatch({ type: "patch", values: { formError: null } });

    const profile: UpdateOrgMemberRequest = {
      name: state.editName,
      phone: state.editPhone,
    };

    // The server ends team access itself when the person becomes an admin.
    if (
      state.editRole !== "admin" &&
      state.editAllTeams !== (state.editingMember.allTeams === true)
    ) {
      profile.allTeams = state.editAllTeams;
    }

    updateMemberMutation.mutate(
      {
        request:
          state.editRole === roleChoice(state.editingMember)
            ? profile
            : { ...profile, ...choiceAssignment(state.editRole) },
        userId: state.editingMember.userId,
      },
      {
        onError: (err) =>
          dispatch({ type: "patch", values: { formError: formatError(err) } }),
        onSuccess: () => {
          dispatch({ type: "patch", values: { editOpen: false } });
          dispatch({ type: "reset-edit" });
        },
      }
    );
  }

  function handleRemove(member: OrgMemberSummary) {
    dispatch({
      type: "patch",
      values: { formError: null, removingMember: member },
    });
  }

  function handleRemoveConfirm() {
    if (!state.removingMember) {
      return;
    }

    dispatch({ type: "patch", values: { formError: null } });
    removeMutation.mutate(state.removingMember.userId, {
      onError: (err) =>
        dispatch({ type: "patch", values: { formError: formatError(err) } }),
      onSuccess: () =>
        dispatch({ type: "patch", values: { removingMember: null } }),
    });
  }

  return {
    addMutation,
    copyWithHint,
    handleAddSubmit,
    handleEditSubmit,
    handleInviteSubmit,
    handleRemove,
    handleRemoveConfirm,
    inviteMutation,
    removeMutation,
    updateMemberMutation,
  };
}

function OrgMembersToolbar({
  canCreateRoles,
  isOrgAdmin,
  onNewRole,
  orgId,
  tab,
  setTab,
  state,
  dispatch,
  invitePending,
  onInviteSubmit,
}: {
  isOrgAdmin: boolean;
  canCreateRoles: boolean;
  onNewRole(): void;
  orgId: string;
  tab: OrgMembersTab;
  setTab(value: OrgMembersTab): void;
  state: OrgMembersState;
  dispatch: React.Dispatch<OrgMembersAction>;
  invitePending: boolean;
  onInviteSubmit(event: React.FormEvent): void;
}) {
  return (
    <div
      aria-label="Organization sections"
      className="flex items-center justify-between gap-3 px-4 py-2"
      role="tablist"
    >
      <OrgMembersTabs isOrgAdmin={isOrgAdmin} onChange={setTab} value={tab} />
      {tab === "members" ? (
        <OrgMembersActions
          inviteEmail={state.inviteEmail}
          inviteFormError={state.formError}
          inviteOpen={state.inviteOpen}
          invitePending={invitePending}
          inviteRole={state.inviteRole}
          onAddMember={() => {
            dispatch({ type: "reset-add" });
            dispatch({ type: "clear-secrets" });
            dispatch({ type: "patch", values: { addOpen: true } });
          }}
          onInviteEmailChange={(value) =>
            dispatch({ type: "patch", values: { inviteEmail: value } })
          }
          onInviteOpenChange={(open) => {
            dispatch({ type: "patch", values: { inviteOpen: open } });

            if (open) {
              dispatch({ type: "reset-invite" });
              dispatch({ type: "clear-secrets" });
            } else {
              dispatch({ type: "reset-invite" });
            }
          }}
          onInviteRoleChange={(value) =>
            dispatch({ type: "patch", values: { inviteRole: value } })
          }
          onInviteSubmit={onInviteSubmit}
          orgId={orgId}
        />
      ) : null}
      {tab === "roles" && canCreateRoles ? (
        <Button onClick={onNewRole} size="sm" type="button" variant="outline">
          New role
        </Button>
      ) : null}
    </div>
  );
}

function OrgMembersSecret({
  state,
  onCopy,
}: {
  state: OrgMembersState;
  onCopy(value: string): void;
}) {
  const secretValue = state.secretValue;

  if (!secretValue) {
    return null;
  }

  return (
    <OrgMembersSecretBanner
      onCopy={() => onCopy(secretValue)}
      secretHint={state.secretHint}
      secretValue={secretValue}
    />
  );
}

function OrgMembersList({
  actions,
  activeOrg,
  dispatch,
  error,
  isLoading,
  members,
  state,
}: {
  actions: ReturnType<typeof useOrgMemberActions>;
  activeOrg: NonNullable<AuthContextValue["activeOrg"]>;
  dispatch: React.Dispatch<OrgMembersAction>;
  error: string | null;
  isLoading: boolean;
  members: OrgMemberSummary[];
  state: OrgMembersState;
}) {
  const { user } = useAuth();
  const setDisabled = useSetOrgMemberDisabled(activeOrg.id);

  const { copyWithHint, handleRemove, removeMutation, updateMemberMutation } =
    actions;

  return (
    <>
      <OrgMembersSecret
        onCopy={(value) => void copyWithHint(value, "secretHint")}
        state={state}
      />

      <div>
        <OrgMembersTable
          canEdit={(member) =>
            canGiveRole(activeOrg, user?.isPlatformAdmin === true, member)
          }
          currentUserEmail={user?.email}
          disablePending={setDisabled.isPending}
          isLoading={isLoading}
          members={members}
          onEdit={(member) => dispatch({ member, type: "open-edit" })}
          onRemove={handleRemove}
          onToggleDisabled={
            user?.isPlatformAdmin
              ? (member) =>
                  setDisabled.mutate(
                    {
                      disabled: !member.disabledAt,
                      userId: member.userId,
                    },
                    { onError: (error) => toast(formatError(error)) }
                  )
              : undefined
          }
          removePending={removeMutation.isPending}
          updatePending={updateMemberMutation.isPending}
        />

        <PendingJoinRequests orgId={activeOrg.id} />
        <PendingInvites orgId={activeOrg.id} />

        {error ? (
          <p className="px-4 pt-2 pb-3 text-destructive text-sm" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </>
  );
}

export function OrgMembersCard() {
  const { activeOrg, updateOrg } = useAuth();
  const orgId = activeOrg?.id ?? null;
  const canManagePeople = hasOrgPermission(activeOrg, "members.manage");

  const {
    data,
    isLoading,
    error: loadError,
  } = useOrgMembers(canManagePeople ? orgId : null);

  const [chosenTab, setTab] = useState<OrgMembersTab>("members");
  const [creatingRole, setCreatingRole] = useState(false);

  const [state, dispatch] = useReducer(
    orgMembersReducer,
    initialOrgMembersState
  );

  const actions = useOrgMemberActions(orgId ?? "", state, dispatch);
  const canCreateRoles = useCanCreateRoles(activeOrg);

  if (!(activeOrg && canManagePeople)) {
    return null;
  }

  // Roles and settings stay with full admins, also after a switch to an org
  // where the user is not one.
  const isOrgAdmin = activeOrg.role === "admin";

  const tab = isOrgAdmin ? chosenTab : "members";

  const {
    addMutation,
    inviteMutation,
    removeMutation,
    updateMemberMutation,
    copyWithHint,
    handleAddSubmit,
    handleEditSubmit,
    handleInviteSubmit,
    handleRemoveConfirm,
  } = actions;

  const members = data?.members ?? [];

  return (
    <>
      <Card className="w-full shadow-none">
        <CardContent className="divide-y divide-border p-0">
          <OrgMembersToolbar
            canCreateRoles={canCreateRoles}
            dispatch={dispatch}
            invitePending={inviteMutation.isPending}
            isOrgAdmin={isOrgAdmin}
            onInviteSubmit={handleInviteSubmit}
            onNewRole={() => setCreatingRole(true)}
            orgId={activeOrg.id}
            setTab={setTab}
            state={state}
            tab={tab}
          />

          {tab === "settings" ? (
            <OrgSettingsTab activeOrg={activeOrg} updateOrg={updateOrg} />
          ) : tab === "roles" ? (
            <OrgRolesPanel
              creating={creatingRole}
              key={activeOrg.id}
              members={members}
              onCreatingChange={setCreatingRole}
              orgId={activeOrg.id}
            />
          ) : (
            <OrgMembersList
              actions={actions}
              activeOrg={activeOrg}
              dispatch={dispatch}
              error={state.formError ?? (loadError && formatError(loadError))}
              isLoading={isLoading}
              members={members}
              state={state}
            />
          )}
        </CardContent>
      </Card>

      <OrgMembersCardDialogs
        addPending={addMutation.isPending}
        dispatch={dispatch}
        onAddSubmit={handleAddSubmit}
        onCopyAddCredential={(value) => copyWithHint(value, "addCopyHint")}
        onEditSubmit={handleEditSubmit}
        onRemoveConfirm={handleRemoveConfirm}
        orgId={activeOrg.id}
        orgName={activeOrg.name}
        removePending={removeMutation.isPending}
        state={state}
        updatePending={updateMemberMutation.isPending}
      />
    </>
  );
}

function OrgSettingsTab({
  activeOrg,
  updateOrg,
}: {
  activeOrg: NonNullable<AuthContextValue["activeOrg"]>;
  updateOrg: AuthContextValue["updateOrg"];
}) {
  return (
    <>
      <MemberApprovalRow activeOrg={activeOrg} updateOrg={updateOrg} />
      <InviteDomainsForm
        allowedDomains={activeOrg.allowedInviteDomains ?? []}
        key={activeOrg.id}
        onSave={(domains) =>
          updateOrg(activeOrg.id, { allowedInviteDomains: domains })
        }
      />
      <OrgIdRow isTeam={Boolean(activeOrg.parentOrgId)} orgId={activeOrg.id} />
    </>
  );
}

function MemberApprovalRow({
  activeOrg,
  updateOrg,
}: {
  activeOrg: NonNullable<AuthContextValue["activeOrg"]>;
  updateOrg: AuthContextValue["updateOrg"];
}) {
  const [busyOrgId, setBusyOrgId] = useState<string | null>(null);
  const busy = busyOrgId === activeOrg.id;

  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3">
      <p className="font-medium text-foreground text-sm">
        Approve new members before they join
      </p>
      <div className="flex shrink-0 items-center gap-2">
        {busy ? <Spinner /> : null}
        <Switch
          aria-label="Approve new members before they join"
          checked={activeOrg.memberApprovalRequired === true}
          disabled={busy}
          onCheckedChange={(checked) =>
            void updateOrgFlag(
              updateOrg,
              activeOrg.id,
              { memberApprovalRequired: checked },
              setBusyOrgId
            )
          }
          size="sm"
        />
      </div>
    </div>
  );
}

function PendingJoinRequests({ orgId }: { orgId: string }) {
  const requests = useOrgJoinRequests(orgId).data?.requests ?? [];
  const review = useReviewOrgJoinRequest(orgId);

  const decide = (approve: boolean, userId: string) =>
    review.mutate(
      { approve, userId },
      { onError: (error) => toast(formatError(error)) }
    );

  if (requests.length === 0) {
    return null;
  }

  return (
    <section
      aria-label="Waiting for approval"
      className="border-border border-t"
    >
      <h3 className="bg-muted/40 px-4 py-2.5 text-muted-foreground text-sm">
        Waiting for approval
      </h3>
      <ul className="divide-y divide-border border-border border-t text-sm">
        {requests.map((request) => (
          <li
            className="flex items-center justify-between gap-3 px-4 py-2"
            key={request.userId}
          >
            <p className="min-w-0 truncate">
              {request.email}
              <span className="ml-1.5 text-muted-foreground">
                {roleName(request)}
              </span>
            </p>
            <div className="flex shrink-0 gap-1">
              <Button
                aria-label={`Approve ${request.email}`}
                disabled={review.isPending}
                onClick={() => decide(true, request.userId)}
                size="sm"
                type="button"
                variant="secondary"
              >
                Approve
              </Button>
              <Button
                aria-label={`Reject ${request.email}`}
                disabled={review.isPending}
                onClick={() => decide(false, request.userId)}
                size="sm"
                type="button"
                variant="ghost"
              >
                Reject
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function PendingInvites({ orgId }: { orgId: string }) {
  const invites = useOrgInvites(orgId).data?.invites ?? [];
  const revoke = useRevokeOrgInvite(orgId);

  if (invites.length === 0) {
    return null;
  }

  return (
    <section aria-label="Pending invites" className="border-border border-t">
      <h3 className="bg-muted/40 px-4 py-2.5 text-muted-foreground text-sm">
        Pending invites
      </h3>
      <ul className="divide-y divide-border border-border border-t text-sm">
        {invites.map((invite) => (
          <li
            className="flex items-center justify-between gap-3 px-4 py-2"
            key={invite.id}
          >
            <p className="min-w-0 truncate">
              {invite.email}
              <span className="ml-1.5 text-muted-foreground">
                {roleName(invite)}
              </span>
            </p>
            <Button
              aria-label={`Revoke invite for ${invite.email}`}
              disabled={revoke.isPending}
              onClick={() =>
                revoke.mutate(invite.id, {
                  onError: (error) => toast(formatError(error)),
                })
              }
              size="sm"
              type="button"
              variant="ghost"
            >
              Revoke
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

const ORG_TABS: ReadonlyArray<readonly [OrgMembersTab, string]> = [
  ["members", "Members"],
  ["roles", "Roles"],
  ["settings", "Settings"],
];

function OrgMembersTabs({
  isOrgAdmin,
  value,
  onChange,
}: {
  isOrgAdmin: boolean;
  value: OrgMembersTab;
  onChange: (tab: OrgMembersTab) => void;
}) {
  const tabs = isOrgAdmin ? ORG_TABS : ORG_TABS.slice(0, 1);

  return (
    <div className="flex gap-1">
      {tabs.map(([tab, label]) => (
        <Button
          aria-selected={value === tab}
          className={value === tab ? undefined : "text-muted-foreground"}
          key={tab}
          onClick={() => onChange(tab)}
          role="tab"
          size="sm"
          type="button"
          variant={value === tab ? "secondary" : "ghost"}
        >
          {label}
        </Button>
      ))}
    </div>
  );
}

function InviteDomainsForm({
  allowedDomains,
  onSave,
}: {
  allowedDomains: string[];
  onSave: (domains: string[]) => Promise<void>;
}) {
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(next: string[]) {
    setSaving(true);
    setError(null);

    try {
      await onSave(next);
      toast("Invite settings saved.");

      return true;
    } catch (err) {
      setError(formatError(err));

      return false;
    } finally {
      setSaving(false);
    }
  }

  async function addDraft() {
    const added = draft
      .split(/[,\s]+/)
      .map((domain) => domain.trim().toLowerCase())
      .filter(Boolean);

    if (added.length === 0) {
      return;
    }

    if (await save([...new Set([...allowedDomains, ...added])])) {
      setDraft("");
    }
  }

  return (
    <div className="space-y-2 px-4 py-4">
      <div className="flex items-center justify-between gap-3">
        <p className="font-medium text-foreground text-sm">Who can join</p>
        {allowedDomains.length > 0 && (
          <span className="text-muted-foreground text-sm tabular-nums">
            {allowedDomains.length}{" "}
            {allowedDomains.length === 1 ? "domain" : "domains"}
          </span>
        )}
      </div>
      <div className="divide-y divide-border overflow-hidden rounded-xl border border-border">
        {allowedDomains.length === 0 && (
          <p className="px-4 py-3 text-muted-foreground text-sm">
            Anyone can be invited
          </p>
        )}
        {allowedDomains.map((domain) => (
          <div
            className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm"
            key={domain}
          >
            <span className="min-w-0 break-all">{domain}</span>
            <Button
              aria-label={`Remove ${domain}`}
              disabled={saving}
              onClick={() =>
                void save(allowedDomains.filter((entry) => entry !== domain))
              }
              size="icon-sm"
              type="button"
              variant="ghost"
            >
              <Cancel01Icon aria-hidden className="size-4" />
            </Button>
          </div>
        ))}
        <div className="flex items-center gap-2 bg-background p-2">
          <Input
            aria-label="Add email domain"
            className="min-w-0 flex-1"
            disabled={saving}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void addDraft();
              }
            }}
            placeholder="Add a domain, e.g. acme.com"
            value={draft}
          />
          <Button
            disabled={saving || draft.trim() === ""}
            onClick={() => void addDraft()}
            type="button"
          >
            Add
          </Button>
        </div>
      </div>
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function OrgMembersCardDialogs({
  state,
  dispatch,
  orgId,
  orgName,
  addPending,
  updatePending,
  removePending,
  onAddSubmit,
  onEditSubmit,
  onRemoveConfirm,
  onCopyAddCredential,
}: {
  state: OrgMembersState;
  dispatch: React.Dispatch<OrgMembersAction>;
  orgId: string;
  orgName: string;
  addPending: boolean;
  updatePending: boolean;
  removePending: boolean;
  onAddSubmit: (event: React.FormEvent) => void;
  onEditSubmit: (event: React.FormEvent) => void;
  onRemoveConfirm: () => void;
  onCopyAddCredential: (value: string) => Promise<void>;
}) {
  return (
    <>
      <OrgMemberAddDialog
        addEmail={state.addEmail}
        addName={state.addName}
        addPhone={state.addPhone}
        addRole={state.addRole}
        copyHint={state.addCopyHint}
        credentials={state.addCredentials}
        formError={state.formError}
        onAddEmailChange={(value) =>
          dispatch({ type: "patch", values: { addEmail: value } })
        }
        onAddNameChange={(value) =>
          dispatch({ type: "patch", values: { addName: value } })
        }
        onAddPhoneChange={(value) =>
          dispatch({ type: "patch", values: { addPhone: value } })
        }
        onAddRoleChange={(value) =>
          dispatch({ type: "patch", values: { addRole: value } })
        }
        onCopyCredential={(value) => void onCopyAddCredential(value)}
        onOpenChange={(open) => {
          dispatch({ type: "patch", values: { addOpen: open } });

          if (!open) {
            dispatch({ type: "reset-add" });
          }
        }}
        onSubmit={onAddSubmit}
        open={state.addOpen}
        orgId={orgId}
        pending={addPending}
      />

      <OrgMemberEditDialog
        editAllTeams={state.editAllTeams}
        editingMember={state.editingMember}
        editName={state.editName}
        editPhone={state.editPhone}
        editRole={state.editRole}
        formError={state.formError}
        onEditAllTeamsChange={(value) =>
          dispatch({ type: "patch", values: { editAllTeams: value } })
        }
        onEditNameChange={(value) =>
          dispatch({ type: "patch", values: { editName: value } })
        }
        onEditPhoneChange={(value) =>
          dispatch({ type: "patch", values: { editPhone: value } })
        }
        onEditRoleChange={(value) =>
          dispatch({ type: "patch", values: { editRole: value } })
        }
        onOpenChange={(open) => {
          dispatch({ type: "patch", values: { editOpen: open } });

          if (!open) {
            dispatch({ type: "reset-edit" });
          }
        }}
        onSubmit={onEditSubmit}
        open={state.editOpen}
        orgId={orgId}
        pending={updatePending}
      />

      <OrgMemberRemoveDialog
        formError={state.removingMember ? state.formError : null}
        member={state.removingMember}
        onConfirm={onRemoveConfirm}
        onOpenChange={(open) => {
          if (!open) {
            dispatch({
              type: "patch",
              values: { formError: null, removingMember: null },
            });
          }
        }}
        orgName={orgName}
        pending={removePending}
      />
    </>
  );
}
