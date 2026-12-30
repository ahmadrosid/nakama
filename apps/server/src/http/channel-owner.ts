import {
  loadDiscordSettingsPublic,
  loadTelegramSettingsPublic,
  loadWhatsAppSettingsPublic,
  NakamaApiError,
} from "@nakama/core";
import { loadSlackSettingsPublic } from "@nakama/core/slack-config";
import type { Context } from "hono";
import { z } from "zod";
import type { AgentService } from "../services/agent-service";
import {
  canManageSharedAgent,
  hasOrgPermission,
  requireActiveOrgIdFromContext,
  requireOrgAdminOrPlatformAdminFromContext,
  requireProfileManageFromContext,
} from "./org-guards";
import { readJson } from "./shared";
import type { AppEnv } from "./types";

export interface ChannelOwnerScope {
  orgId: string;
  profileId: string;
}

const accessSettingsLoaders = {
  discord: loadDiscordSettingsPublic,
  slack: loadSlackSettingsPublic,
  telegram: loadTelegramSettingsPublic,
  whatsapp: loadWhatsAppSettingsPublic,
};

// Strict, so a request with any other change needs the permission.
const removalSchema = z.strictObject({
  allowAnyone: z.boolean().optional(),
  allowedPhones: z.string().optional(),
  allowedUserIds: z.string().optional(),
  allowUnpairedGroupMembers: z.boolean().optional(),
  allowWorkspace: z.boolean().optional(),
  profileId: z.string().optional(),
});

const savedIds = z.array(z.coerce.string()).default([]);

const savedAccessSchema = z.object({
  allowAnyone: z.boolean().default(false),
  allowedPhones: savedIds,
  allowedUserIds: savedIds,
  allowUnpairedGroupMembers: z.boolean().default(false),
  allowWorkspace: z.boolean().default(false),
  pairedUserIds: savedIds,
});

/**
 * True for a request that can only take people off a channel.
 */
async function onlyRemovesAccess(
  c: Context<AppEnv>,
  owner: ChannelOwnerScope
): Promise<boolean> {
  const { method, path } = c.req;

  if (method === "POST") {
    return /^\/v1\/settings\/telegram\/requests\/[^/]+\/deny$/.test(path);
  }

  const channel = path.match(
    /^\/v1\/settings\/(discord|slack|telegram|whatsapp)$/
  )?.[1];

  if (method !== "PUT" || !channel) {
    return false;
  }

  // The handler reads the body again, so this reads a copy.
  const changes = removalSchema.safeParse(await readJson(c.req.raw.clone()));

  if (!changes.success) {
    return false;
  }

  const {
    allowedPhones,
    allowedUserIds,
    profileId: _,
    ...flags
  } = changes.data;

  const lists = [allowedPhones, allowedUserIds].filter(
    (list) => list !== undefined
  );

  if (lists.length + Object.keys(flags).length === 0) {
    return false;
  }

  // SAFETY: The pattern above matches only the keys of this object.
  const load =
    accessSettingsLoaders[channel as keyof typeof accessSettingsLoaders];

  const saved = savedAccessSchema.parse(await load(owner));

  const admitted = new Set([
    ...saved.allowedPhones,
    ...saved.allowedUserIds,
    ...saved.pairedUserIds,
  ]);

  return (
    lists
      .flatMap((list) => list.split(","))
      .map((id) => id.trim())
      .every((id) => !id || admitted.has(id)) &&
    (!flags.allowAnyone || saved.allowAnyone) &&
    (!flags.allowUnpairedGroupMembers || saved.allowUnpairedGroupMembers) &&
    (!flags.allowWorkspace || saved.allowWorkspace)
  );
}

/**
 * The owner of a channel connection: the caller's active organization and the
 * agent they selected. Every channel resolves it here so one check decides who
 * may manage a connection.
 */
export async function resolveChannelOwner(
  c: Context<AppEnv>,
  agent: AgentService
): Promise<ChannelOwnerScope> {
  const orgId = requireActiveOrgIdFromContext(c);
  const profileId = c.req.query("profileId")?.trim();

  if (!profileId) {
    // Without an agent there is nothing a member could own.
    requireOrgAdminOrPlatformAdminFromContext(c);

    throw new NakamaApiError("Choose an agent to manage this connection.", 400);
  }

  // Admins manage any agent's connections. Members manage their own agent's.
  const auth = await requireProfileManageFromContext(c, agent, {
    allowOrgAdmin: true,
    profileId,
  });

  // A member can lose the right to make connections. Reading one and taking people
  // off it stay open, because the channel keeps running.
  if (
    c.req.method !== "GET" &&
    !auth.isPlatformAdmin &&
    !hasOrgPermission(auth, "connections.manage")
  ) {
    const access = await agent.getProfileAccess(orgId, profileId);

    if (
      !(
        (access && canManageSharedAgent(auth, access)) ||
        (await onlyRemovesAccess(c, { orgId, profileId }))
      )
    ) {
      throw new NakamaApiError("Forbidden", 403);
    }
  }

  const { profile } = await agent.profiles.getProfile(orgId, profileId);

  // A channel worker talks to the server as the local client, and the server
  // refuses that client for Super Nakama, so such a bridge can never answer.
  if (profile.isSuper) {
    throw new NakamaApiError(
      "Super Nakama cannot be connected to a channel. Choose another agent.",
      400
    );
  }

  return { orgId, profileId };
}
