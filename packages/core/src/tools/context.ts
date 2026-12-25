import path from "node:path";
import { NakamaApiError } from "../api-error";
import type { OrgRole, ToolContext } from "../contract";
import { getProfileSoulDir } from "../soul/resolve";

/** Tool calls require organization membership. */
export function requireToolOrgMember(context: ToolContext): void {
  if (context.orgRole !== "admin" && context.orgRole !== "member") {
    throw new NakamaApiError("Forbidden", 403);
  }
}

/** Shared sets in a root organization are reserved for admins. */
export function canReadOrgSharedSet(
  access: { isPlatformAdmin?: boolean; orgRole?: OrgRole | null },
  organization: { parentOrgId?: string | null } | null | undefined
): boolean {
  return Boolean(
    organization?.parentOrgId ||
    access.orgRole === "admin" ||
    access.isPlatformAdmin
  );
}

export function buildToolExecutionContext(context: ToolContext): ToolContext {
  if (context.workspaceRoot?.trim()) {
    const workspaceRoot = context.workspaceRoot.trim();

    if (!path.isAbsolute(workspaceRoot)) {
      throw new Error(
        "workspaceRoot must be an absolute path; relative roots resolve against process.cwd() and break profile isolation."
      );
    }

    return { ...context, workspaceRoot };
  }

  const orgId = context.orgId?.trim();
  const profileId = context.profileId?.trim();

  if (Boolean(orgId) !== Boolean(profileId)) {
    throw new Error(
      "orgId and profileId must both be set to derive workspaceRoot, or neither."
    );
  }

  if (!(orgId && profileId)) {
    return context;
  }

  return {
    ...context,
    orgId,
    profileId,
    workspaceRoot: getProfileSoulDir(orgId, profileId),
  };
}

/**
 * A Code mode chat's project folder, or the folder a local CLI chat was
 * allowed to work in. File tools work there, not in the profile.
 */
export function projectWorkspaceRoot(context: ToolContext): string | undefined {
  return context.channel === "code" || context.channel === "cli"
    ? context.codingWorkspaceRoot?.trim() || undefined
    : undefined;
}
