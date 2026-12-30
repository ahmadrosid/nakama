import { NakamaApiError, resolveOrgPermissions } from "@nakama/core";
import { canAccessSuperNakamaProfile } from "@nakama/core/profiles";
import { BUILTIN_TOOL_IDS } from "@nakama/core/tools/protected";
import type { DatabaseAdapter } from "@nakama/db";

/**
 * Caller role context used to gate access to admin-only profiles (e.g. Super
 * Nakama). `userId` is the person saving, whose Composio sign-ins runs use.
 */
export type ProfileAccess = Parameters<
  typeof canAccessSuperNakamaProfile
>[0] & { userId?: string | null };

/** Why this person may not automate the profile, or null when they may. */
export async function automationRefusal(
  db: DatabaseAdapter,
  profileId: string,
  access?: ProfileAccess
): Promise<string | null> {
  if (access?.isPlatformAdmin) {
    return null;
  }

  const profile = await db.getProfile(profileId);

  // As in chat, a private agent is closed to org admins too.
  if (
    profile?.sharedWithTeam === false &&
    profile.ownerUserId !== access?.userId
  ) {
    return "This agent is private.";
  }

  if (access?.orgRole === "admin") {
    return null;
  }

  if (profile?.isSuper) {
    return "Super Nakama is only available to org admins.";
  }

  // A shared agent runs its source's tools, as in resolveProfileTools.
  const instance = profile?.orgId
    ? await db.getSharedAgentInstance(profile.orgId, profileId)
    : null;

  const tools = await db.listToolsForProfile(
    instance?.sourceProfileId ?? profileId
  );

  return tools.some((tool) => tool.id === BUILTIN_TOOL_IDS.email)
    ? "Only org admins can automate an agent that has the email tool."
    : null;
}

/**
 * Members have this by default but can lose it. The check reads the member row, so
 * routes and chat tools get the same answer. A caller without `userId` is the
 * runner or a chat-channel person with no Nakama account.
 */
export async function assertCanManageAutomations(
  db: DatabaseAdapter,
  orgId: string,
  access?: ProfileAccess
): Promise<void> {
  if (!access?.userId || access.isPlatformAdmin) {
    return;
  }

  const member = await db.getOrgMember(orgId, access.userId);

  if (!resolveOrgPermissions(member).includes("automations.manage")) {
    throw new NakamaApiError("Your role cannot manage automations.", 403);
  }
}

/** Automation turns may use Super Nakama's tools or the email tool, so only an admin may write, run, read or delete one on such a profile. On a private agent only its owner may. */
export async function assertCanAutomateMailbox(
  db: DatabaseAdapter,
  profileId: string,
  access?: ProfileAccess
): Promise<void> {
  const refusal = await automationRefusal(db, profileId, access);

  if (refusal) {
    throw new NakamaApiError(refusal, 403);
  }
}

export async function resolveProfileId(
  db: DatabaseAdapter,
  orgId: string,
  profileId?: string,
  access?: ProfileAccess
): Promise<string> {
  const trimmed = profileId?.trim();

  if (trimmed) {
    const profile = await db.getProfileForOrg(trimmed, orgId);

    if (profile) {
      if (profile.isSuper && !canAccessSuperNakamaProfile(access ?? {})) {
        throw new NakamaApiError(
          "Super Nakama is only available to org admins.",
          403
        );
      }

      return profile.id;
    }

    throw new Error("Profile not found.");
  }

  const defaultProfile = await db.getDefaultProfileForOrg(orgId);

  if (!defaultProfile) {
    throw new Error("No default profile exists for this organization.");
  }

  return defaultProfile.id;
}
