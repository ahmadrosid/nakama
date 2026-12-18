import type { OrgRole, ProfileSummary } from "./contract";

export function canAccessSuperNakamaProfile(options: {
  orgRole?: OrgRole | null;
  isPlatformAdmin?: boolean;
}): boolean {
  return options.isPlatformAdmin === true || options.orgRole === "admin";
}

interface ChatAccessOptions {
  excludeSuperNakama?: boolean;
  isPlatformAdmin?: boolean;
  orgRole?: OrgRole | null;
  userId?: string;
}

/** True when the chat list shows this profile to the caller. */
export function canChatWithProfile(
  profile: {
    isSuper: boolean;
    ownerUserId?: string | null;
    sharedWithTeam?: boolean;
  },
  options: ChatAccessOptions = {}
): boolean {
  if (
    profile.isSuper &&
    (options.excludeSuperNakama || !canAccessSuperNakamaProfile(options))
  ) {
    return false;
  }

  return (
    options.isPlatformAdmin === true ||
    profile.sharedWithTeam !== false ||
    (options.userId !== undefined && profile.ownerUserId === options.userId)
  );
}

export function filterProfilesForChatAccess(
  profiles: ProfileSummary[],
  options: ChatAccessOptions = {}
): ProfileSummary[] {
  return profiles.filter((profile) => canChatWithProfile(profile, options));
}

export function slugifyProfileName(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 64) || "profile"
  );
}

export function sortProfilesForPicker(
  profiles: ProfileSummary[]
): ProfileSummary[] {
  return [...profiles].sort((left, right) => {
    if (left.isDefault && !right.isDefault) {
      return -1;
    }

    if (right.isDefault && !left.isDefault) {
      return 1;
    }

    return left.name.localeCompare(right.name);
  });
}

export function resolveProfileInput(
  profiles: ProfileSummary[],
  input: string
): ProfileSummary | undefined {
  const trimmed = input.trim();

  if (!trimmed) {
    return;
  }

  const exactId = profiles.find((profile) => profile.id === trimmed);

  if (exactId) {
    return exactId;
  }

  const lower = trimmed.toLowerCase();

  const superNakamaAliases = new Set([
    "super_nakama",
    "super-nakama",
    "supernakama",
    "super nakama",
    "super_bot",
    "super-bot",
    "superbot",
    "super bot",
  ]);

  if (superNakamaAliases.has(lower)) {
    const superNakamas = profiles.filter((profile) => profile.isSuper);

    if (superNakamas.length === 1) {
      return superNakamas[0];
    }
  }

  const exactName = profiles.filter(
    (profile) => profile.name.toLowerCase() === lower
  );

  if (exactName.length === 1) {
    return exactName[0];
  }

  const slugMatches = profiles.filter(
    (profile) =>
      slugifyProfileName(profile.name) === lower ||
      slugifyProfileName(profile.id) === lower
  );

  if (slugMatches.length === 1) {
    return slugMatches[0];
  }

  const sorted = sortProfilesForPicker(profiles);
  const numeric = Number(trimmed);

  if (Number.isInteger(numeric) && numeric >= 1 && numeric <= sorted.length) {
    return sorted[numeric - 1];
  }

  const partialMatches = profiles.filter(
    (profile) =>
      profile.id.toLowerCase().includes(lower) ||
      profile.name.toLowerCase().includes(lower)
  );

  if (partialMatches.length === 1) {
    return partialMatches[0];
  }

  return findNearSlugProfileMatch(profiles, trimmed);
}

export function isProfileSelectionIndexInput(
  input: string,
  profileCount: number
): boolean {
  const trimmed = input.trim();

  if (!trimmed || trimmed.startsWith("/") || /\s/.test(trimmed)) {
    return false;
  }

  const numeric = Number(trimmed);

  return Number.isInteger(numeric) && numeric >= 1 && numeric <= profileCount;
}

function levenshtein(left: string, right: string): number {
  if (left === right) {
    return 0;
  }

  const rows = left.length + 1;
  const cols = right.length + 1;

  const matrix = Array.from({ length: rows }, (_, rowIndex) =>
    Array.from({ length: cols }, (_, colIndex) =>
      rowIndex === 0 ? colIndex : colIndex === 0 ? rowIndex : 0
    )
  );

  for (let rowIndex = 1; rowIndex < rows; rowIndex += 1) {
    for (let colIndex = 1; colIndex < cols; colIndex += 1) {
      const cost = left[rowIndex - 1] === right[colIndex - 1] ? 0 : 1;
      matrix[rowIndex]![colIndex] = Math.min(
        matrix[rowIndex - 1]![colIndex]! + 1,
        matrix[rowIndex]![colIndex - 1]! + 1,
        matrix[rowIndex - 1]![colIndex - 1]! + cost
      );
    }
  }

  return matrix[rows - 1]![cols - 1]!;
}

function findNearSlugProfileMatch(
  profiles: ProfileSummary[],
  input: string
): ProfileSummary | undefined {
  const lower = input.trim().toLowerCase();

  if (!lower.includes("-")) {
    return;
  }

  const nearMatches = profiles.filter(
    (profile) => levenshtein(slugifyProfileName(profile.name), lower) <= 1
  );

  return nearMatches.length === 1 ? nearMatches[0] : undefined;
}

function formatProfileListLine(profile: ProfileSummary, index: number): string {
  const markers = [
    profile.isDefault ? "default" : null,
    profile.isSuper ? "orchestrator" : null,
    profile.id,
  ]
    .filter(Boolean)
    .join(", ");

  return `${index + 1}. ${profile.name} (${markers})`;
}

export interface ProfileScope {
  orgId: string;
  orgName: string;
  profiles: ProfileSummary[];
}

export function resolveProfileInScopes(
  scopes: ProfileScope[],
  input: string
):
  | { scope: ProfileScope; profile: ProfileSummary }
  | { ambiguous: string }
  | null {
  const matches: Array<{ scope: ProfileScope; profile: ProfileSummary }> = [];

  for (const scope of scopes) {
    const profile = resolveProfileInput(scope.profiles, input);

    if (profile) {
      matches.push({ profile, scope });
    }
  }

  const [onlyMatch] = matches;

  if (!onlyMatch) {
    return null;
  }

  if (matches.length === 1) {
    return { profile: onlyMatch.profile, scope: onlyMatch.scope };
  }

  return {
    ambiguous: matches
      .map(({ scope, profile }) => `${profile.name} in ${scope.orgName}`)
      .join(", "),
  };
}

export function formatProfileSelectionPrompt(
  profiles: ProfileSummary[],
  currentProfileId?: string | null,
  orgName?: string | null
): string {
  const sorted = sortProfilesForPicker(profiles);

  const current = currentProfileId
    ? sorted.find((profile) => profile.id === currentProfileId)
    : undefined;

  return [
    orgName
      ? `Choose a profile in ${orgName} (reply with a number, id, or name):`
      : "Choose a profile (reply with a number, id, or name):",
    "",
    ...sorted.map((profile, index) => formatProfileListLine(profile, index)),
    "",
    current ? `Current: ${current.name}` : "Current: none selected",
    "",
    "Switch with /profile 2, /profile <id>, or /profile <name>",
    "/profile — show this list again",
  ].join("\n");
}

export function formatProfileSwitchConfirmation(profileName: string): string {
  return `Now using ${profileName}. Chat history reset.`;
}

export function pickProfileForOrg(
  profiles: ProfileSummary[],
  preferredProfileId?: string
): ProfileSummary {
  if (preferredProfileId) {
    const match = resolveProfileInput(profiles, preferredProfileId);

    if (match) {
      return match;
    }
  }

  const defaultProfile = profiles.find((profile) => profile.isDefault);

  if (defaultProfile) {
    return defaultProfile;
  }

  const [firstProfile] = profiles;

  if (!firstProfile) {
    throw new Error("No profiles are available.");
  }

  return firstProfile;
}

/** The connection owner's agent, or an error when it was deleted after the connection was saved. */
export async function findOwnerProfile(
  client: {
    listProfiles(orgId?: string): Promise<{ profiles: ProfileSummary[] }>;
  },
  owner: { orgId: string; profileId: string }
): Promise<ProfileSummary> {
  const { profiles } = await client.listProfiles(owner.orgId);
  const profile = profiles.find((entry) => entry.id === owner.profileId);

  if (!profile) {
    throw new Error("The connection owner is unavailable.");
  }

  return profile;
}

/**
 * One scope per org that has profiles, in org order. The org travels with each
 * request: borrowing client.setOrgId per iteration let a concurrent chat read
 * another org's profiles between the awaits.
 */
export async function listProfileScopes(
  orgs: Array<{ id: string; name: string }>,
  listProfiles: (orgId: string) => Promise<ProfileSummary[]>
): Promise<ProfileScope[]> {
  const scopes: ProfileScope[] = [];

  for (const org of orgs) {
    const profiles = await listProfiles(org.id);

    if (profiles.length > 0) {
      scopes.push({ orgId: org.id, orgName: org.name, profiles });
    }
  }

  return scopes;
}
