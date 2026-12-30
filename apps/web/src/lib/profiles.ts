import type { ProfileSummary } from "@nakama/core/contract";
import { canAdministerAgent, type OrgAccess } from "@/lib/org-roles";

export function findSuperNakamaProfile(
  profiles: ProfileSummary[]
): ProfileSummary | undefined {
  return profiles.find((profile) => profile.isSuper);
}

/** Profile id to open for Super Nakama chat CTAs, or null when none exists. */
export function resolveSuperNakamaChatProfileId(
  profiles: Array<Pick<ProfileSummary, "id" | "isSuper">>
): string | null {
  return profiles.find((profile) => profile.isSuper)?.id ?? null;
}

/** True for the member who created the agent. Admin-created agents have no owner. */
export function isProfileOwner(
  profile: Pick<ProfileSummary, "ownerUserId"> | null | undefined,
  userId: string | undefined
): boolean {
  return Boolean(userId) && profile?.ownerUserId === userId;
}

/** True when the user can change the agent's tools. Shared agents are read-only. */
export function canManageAgent(
  profile:
    | (Pick<ProfileSummary, "isSuper" | "ownerUserId" | "sharedWithTeam"> & {
        sharedAgent?: unknown;
      })
    | undefined,
  user: { id?: string; isPlatformAdmin?: boolean } | null | undefined,
  org: OrgAccess
): boolean {
  return (
    profile !== undefined &&
    !profile.sharedAgent &&
    (canAdministerAgent(profile, org) ||
      user?.isPlatformAdmin === true ||
      isProfileOwner(profile, user?.id))
  );
}

export function findDefaultProfile(
  profiles: ProfileSummary[]
): ProfileSummary | undefined {
  return profiles.find((profile) => profile.isDefault) ?? profiles[0];
}

export function resolveInitialProfileId(
  profiles: Array<Pick<ProfileSummary, "id" | "isDefault">>
): string {
  return (
    profiles.find((profile) => profile.isDefault)?.id ?? profiles[0]?.id ?? ""
  );
}
