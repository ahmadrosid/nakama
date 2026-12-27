import {
  type CustomOrgRole,
  ORG_PERMISSIONS,
  type OrgPermission,
  type OrgRole,
  type OrgRoleAssignment,
  type ProfileSummary,
  resolveOrgPermissions,
} from "@nakama/core/contract";

/** What the web app knows about a person's access to one org. */
export type OrgAccess =
  | { permissions?: readonly OrgPermission[]; role?: string }
  | null
  | undefined;

export const PERMISSION_GROUPS: ReadonlyArray<{
  label: string;
  permissions: readonly OrgPermission[];
}> = [
  {
    label: "Use",
    permissions: ["agents.create", "automations.manage", "connections.manage"],
  },
  {
    label: "Manage",
    permissions: [
      "members.manage",
      "agents.manage",
      "skills.review",
      "integrations.manage",
      "audit.read",
    ],
  },
];

export const PERMISSION_LABELS: Record<OrgPermission, string> = {
  "agents.create": "Create agents",
  "agents.manage": "Shared agents",
  "audit.read": "Audit and usage",
  "automations.manage": "Manage automations",
  "connections.manage": "Connect accounts",
  "integrations.manage": "Integrations",
  "members.manage": "People",
  "skills.review": "Skills and memory",
};

const ROLE_LABELS: Record<OrgRole, string> = {
  admin: "Admin",
  member: "Member",
};

function orgPermissions(org: OrgAccess): readonly OrgPermission[] {
  if (org?.permissions) {
    return org.permissions;
  }

  // An older server sends only the role.
  return org?.role === "admin" || org?.role === "member"
    ? resolveOrgPermissions({ role: org.role })
    : [];
}

export function hasOrgPermission(
  org: OrgAccess,
  permission: OrgPermission
): boolean {
  return orgPermissions(org).includes(permission);
}

/** Same rule as the server: `agents.manage` reaches shared agents only. */
export function canAdministerAgent(
  profile: Pick<ProfileSummary, "isSuper" | "sharedWithTeam">,
  org: OrgAccess
): boolean {
  return (
    org?.role === "admin" ||
    (hasOrgPermission(org, "agents.manage") &&
      profile.sharedWithTeam !== false &&
      !profile.isSuper)
  );
}

/** Same rule as the server: nobody gives or edits access above their own. */
export function canGiveRole(
  org: OrgAccess,
  isPlatformAdmin: boolean,
  target: OrgRoleAssignment
): boolean {
  if (isPlatformAdmin || org?.role === "admin") {
    return true;
  }

  return (
    target.role !== "admin" &&
    resolveOrgPermissions(target).every((permission) =>
      hasOrgPermission(org, permission)
    )
  );
}

export function permissionSummary(
  permissions: readonly OrgPermission[]
): string {
  const granted = new Set(permissions);

  return granted.size === ORG_PERMISSIONS.length
    ? "All permissions"
    : ORG_PERMISSIONS.filter((permission) => granted.has(permission))
        .map((permission) => PERMISSION_LABELS[permission])
        .join(", ") || "Chat only";
}

export function roleName(entry: {
  customRole?: Pick<CustomOrgRole, "name"> | null;
  role: OrgRole;
}): string {
  return entry.customRole?.name ?? ROLE_LABELS[entry.role];
}

/** A picked role: "admin", "member" or the id of a custom role. */
export function roleChoice(entry: {
  customRole?: Pick<CustomOrgRole, "id"> | null;
  role: OrgRole;
}): string {
  return entry.customRole?.id ?? entry.role;
}

export function choiceAssignment(choice: string): {
  customRoleId: string | null;
  role: OrgRole;
} {
  return choice === "admin" || choice === "member"
    ? { customRoleId: null, role: choice }
    : { customRoleId: choice, role: "member" };
}
