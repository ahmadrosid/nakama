import {
  type OrgAssignment,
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

/** What a role picker holds and a member request sends. */
export interface OrgRoleChoice {
  assignment?: OrgAssignment;
  role: OrgRole;
}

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

export function roleName(entry: OrgRoleAssignment): string {
  return entry.roleName ?? ROLE_LABELS[entry.role];
}
