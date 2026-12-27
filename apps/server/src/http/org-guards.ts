import {
  canReadOrgSharedSet,
  NakamaApiError,
  type OrgPermission,
  type ProfileResponse,
} from "@nakama/core";
import type { Context } from "hono";
import { getRequestAuth, type RequestAuthContext } from "./shared";
import type { AppEnv } from "./types";

export function requireOrgAdmin(auth: RequestAuthContext): void {
  if (auth.orgRole !== "admin") {
    throw new NakamaApiError("Forbidden", 403);
  }
}

export function requireOrgMember(auth: RequestAuthContext): void {
  if (auth.orgRole !== "admin" && auth.orgRole !== "member") {
    throw new NakamaApiError("Forbidden", 403);
  }
}

export function hasOrgPermission(
  auth: RequestAuthContext,
  permission: OrgPermission
): boolean {
  return auth.orgPermissions?.includes(permission) ?? false;
}

/**
 * `allowPlatformAdmin` admits a platform admin who has no membership in the
 * org. Leave it out on routes that only the org's own people may use.
 */
export function requireOrgPermissionFromContext(
  c: Context<AppEnv>,
  permission: OrgPermission,
  options: { allowPlatformAdmin?: boolean } = {}
): RequestAuthContext {
  const auth = getRequestAuth(c);

  if (
    !(
      hasOrgPermission(auth, permission) ||
      (options.allowPlatformAdmin && auth.isPlatformAdmin)
    )
  ) {
    throw new NakamaApiError("Forbidden", 403);
  }

  return auth;
}

/** A member of the org who may use a member power that a custom role can take away. */
export function requireOrgMemberPermissionFromContext(
  c: Context<AppEnv>,
  permission: OrgPermission
): RequestAuthContext {
  requireOrgMemberFromContext(c);

  return requireOrgPermissionFromContext(c, permission, {
    allowPlatformAdmin: true,
  });
}

/** `agents.manage` reaches the agents the org shares, never a private one or Super Nakama. */
export function canManageSharedAgent(
  auth: RequestAuthContext,
  agent: { isSuper: boolean; sharedWithTeam: boolean }
): boolean {
  return (
    hasOrgPermission(auth, "agents.manage") &&
    agent.sharedWithTeam &&
    !agent.isSuper
  );
}

export function requirePlatformAdmin(auth: RequestAuthContext): void {
  if (!auth.isPlatformAdmin) {
    throw new NakamaApiError("Forbidden", 403);
  }
}

export function requireOrgAdminFromContext(
  c: Context<AppEnv>
): RequestAuthContext {
  const auth = getRequestAuth(c);
  requireOrgAdmin(auth);

  return auth;
}

/**
 * A root org's published set is admin-only; child orgs consume their parent's
 * set as members (#2431). A 404 keeps org membership opaque, like the sibling
 * publication routes.
 */
export function requireRootOrgSharedSetAccess(
  auth: RequestAuthContext,
  organization: { parentOrgId?: string | null } | null | undefined
): void {
  if (!canReadOrgSharedSet(auth, organization)) {
    throw new NakamaApiError("Not found", 404);
  }
}

export function isOrgAdminOrPlatformAdmin(auth: RequestAuthContext): boolean {
  return auth.orgRole === "admin" || auth.isPlatformAdmin;
}

function requireOrgAdminOrPlatformAdmin(auth: RequestAuthContext): void {
  if (!isOrgAdminOrPlatformAdmin(auth)) {
    throw new NakamaApiError("Forbidden", 403);
  }
}

export function requireOrgAdminOrPlatformAdminFromContext(
  c: Context<AppEnv>
): RequestAuthContext {
  const auth = getRequestAuth(c);
  requireOrgAdminOrPlatformAdmin(auth);

  return auth;
}

export function requireOrgMemberFromContext(
  c: Context<AppEnv>
): RequestAuthContext {
  const auth = getRequestAuth(c);
  requireOrgMember(auth);

  return auth;
}

/**
 * The profile detail a caller may see. MCP servers are admin resources, so
 * their raw provider errors go only to admins. A member who does not own the
 * agent also gets no system prompt, the same rule the soul routes use.
 */
export function profileResponseFor(
  c: Context<AppEnv>,
  response: ProfileResponse,
  options: { ownsProfile: boolean } = { ownsProfile: true }
): ProfileResponse {
  const auth = getRequestAuth(c);

  if (auth.isPlatformAdmin || auth.orgRole === "admin") {
    return response;
  }

  return {
    profile: {
      ...response.profile,
      mcpServers: response.profile.mcpServers.map((server) => ({
        ...server,
        lastError: null,
      })),
      systemPrompt: options.ownsProfile ? response.profile.systemPrompt : "",
    },
  };
}

interface ProfileOwnerLookup {
  getProfileAccess(
    orgId: string,
    profileId: string
  ): Promise<{
    isSuper: boolean;
    ownerUserId: string | null;
    sharedWithTeam: boolean;
  } | null>;
}

/**
 * Platform admins manage every agent, and org admins too when `allowOrgAdmin`
 * is set. Where org admins may, so may a custom role with `agents.manage`, but
 * only on shared agents. Members manage only the agents they created.
 */
export async function requireProfileManageFromContext(
  c: Context<AppEnv>,
  agent: ProfileOwnerLookup,
  options: { allowOrgAdmin?: boolean; profileId?: string } = {}
): Promise<RequestAuthContext> {
  const auth = getRequestAuth(c);

  if (
    auth.isPlatformAdmin ||
    (options.allowOrgAdmin && auth.orgRole === "admin")
  ) {
    return auth;
  }

  requireOrgMember(auth);

  // A missing agent answers 403 too, so members cannot probe which ids exist.
  // A failed lookup is not a missing agent: it throws, so it is not a 403.
  const found = await agent.getProfileAccess(
    requireActiveOrgIdFromContext(c),
    options.profileId ?? decodeURIComponent(c.req.param("profileId") ?? "")
  );

  if (found && options.allowOrgAdmin && canManageSharedAgent(auth, found)) {
    return auth;
  }

  if (!found || found.isSuper || found.ownerUserId !== auth.user.id) {
    throw new NakamaApiError("Forbidden", 403);
  }

  return auth;
}

/**
 * Null for an agent owner, an org admin or a platform admin, who reach every
 * artifact. Any other org member gets their own user id back and reaches only
 * the artifacts they made (#1816, #2314).
 */
export async function artifactCreatorScopeFromContext(
  c: Context<AppEnv>,
  agent: ProfileOwnerLookup
): Promise<string | null> {
  const auth = getRequestAuth(c);

  if (auth.isPlatformAdmin || auth.orgRole === "admin") {
    return null;
  }

  requireOrgMember(auth);

  // Same answer as the manage guard for a missing agent: no probing ids.
  const found = await agent.getProfileAccess(
    requireActiveOrgIdFromContext(c),
    decodeURIComponent(c.req.param("profileId") ?? "")
  );

  if (!found) {
    throw new NakamaApiError("Forbidden", 403);
  }

  return !found.isSuper && found.ownerUserId === auth.user.id
    ? null
    : auth.user.id;
}

export function requirePlatformAdminFromContext(
  c: Context<AppEnv>
): RequestAuthContext {
  const auth = getRequestAuth(c);
  requirePlatformAdmin(auth);

  return auth;
}

/** The route's `:orgId`; another org than the caller's reads as not found. */
export function resolvePathOrgId(
  c: { req: { param: (n: string) => string } },
  authOrgId: string
): string {
  const orgId = decodeURIComponent(c.req.param("orgId"));

  if (authOrgId !== orgId) {
    throw new NakamaApiError("Not found", 404);
  }

  return orgId;
}

export function requireActiveOrgIdFromContext(c: Context<AppEnv>): string {
  const orgId = getRequestAuth(c).activeOrgId?.trim();

  if (!orgId) {
    throw new NakamaApiError("Organization context required", 400);
  }

  return orgId;
}
