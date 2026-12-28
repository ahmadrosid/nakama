// SPDX-License-Identifier: Elastic-2.0
import { NakamaApiError } from "@nakama/core";
import {
  MAX_ORG_ROLE_NAME_LENGTH,
  MAX_ORG_ROLES,
  ORG_PERMISSIONS,
  type SaveOrgRoleRequest,
} from "@nakama/core/contract";
import {
  type DatabaseAdapter,
  ORG_ROLES,
  type StoredOrgRoleRecord,
} from "@nakama/db";

/** Makes a role, or changes the one `roleId` names. */
export async function saveCustomRole(
  databaseAdapter: DatabaseAdapter,
  orgId: string,
  input: SaveOrgRoleRequest,
  roleId?: string
): Promise<StoredOrgRoleRecord> {
  const name = input.name.trim().replace(/\s+/g, " ");

  if (!name || name.length > MAX_ORG_ROLE_NAME_LENGTH) {
    throw new NakamaApiError(
      `Role name must be 1 to ${MAX_ORG_ROLE_NAME_LENGTH} characters.`,
      400
    );
  }

  const lowerName = name.toLowerCase();

  if (ORG_ROLES.some((role) => role === lowerName)) {
    throw new NakamaApiError("This role name is built in.", 409);
  }

  const roles = await databaseAdapter.listOrgRoles(orgId);
  const existing = roles.find((role) => role.id === roleId);

  if (roleId && !existing) {
    throw new NakamaApiError("Not found", 404);
  }

  const nameTaken = () =>
    new NakamaApiError("A role with that name already exists.", 409);

  if (
    roles.some(
      (role) => role.id !== roleId && role.name.toLowerCase() === lowerName
    )
  ) {
    throw nameTaken();
  }

  if (!existing && roles.length >= MAX_ORG_ROLES) {
    throw new NakamaApiError(
      `An organization can have ${MAX_ORG_ROLES} roles.`,
      409
    );
  }

  const now = new Date().toISOString();

  const record: StoredOrgRoleRecord = {
    createdAt: existing?.createdAt ?? now,
    id: existing?.id ?? `role_${crypto.randomUUID().replace(/-/g, "")}`,
    name,
    orgId,
    permissions: ORG_PERMISSIONS.filter((permission) =>
      input.permissions.includes(permission)
    ),
    updatedAt: now,
  };

  // The statements check again, so two saves at once cannot share a name.
  const saved = existing
    ? await databaseAdapter.updateOrgRole(record)
    : await databaseAdapter.createOrgRole(record);

  if (!saved) {
    throw nameTaken();
  }

  // The webhook check already refuses these secrets; delete them so that a
  // later role edit does not bring them back.
  if (existing && !record.permissions.includes("automations.manage")) {
    const teams = (await databaseAdapter.listOrganizations()).filter(
      (org) => org.parentOrgId === orgId
    );

    for (const roleOrgId of [orgId, ...teams.map((team) => team.id)]) {
      for (const member of await databaseAdapter.listOrgMembers(roleOrgId)) {
        if (
          member.customRoleId === record.id &&
          !(await databaseAdapter.getUserById(member.userId))?.isPlatformAdmin
        ) {
          await databaseAdapter.deleteAutomationWebhookSecretsForUser(
            member.userId,
            roleOrgId
          );
        }
      }
    }
  }

  return record;
}
