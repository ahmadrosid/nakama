import type { CustomOrgRole, OrgRole } from "@nakama/core/contract";
import { useState } from "react";
import { useAuth } from "@/context/use-auth";
import { useOrgRoles } from "@/hooks/use-org-members";
import { formatError } from "@/lib/client";
import { canGiveRole, permissionSummary, roleName } from "@/lib/org-roles";

const ROLE_HINTS: Record<OrgRole, string> = {
  admin: "Manages members and settings",
  member: "Chats and uses agents",
};

const NO_ROLES: CustomOrgRole[] = [];

/** `value` is "admin", "member" or the id of a custom role. */
export function OrgMemberRoleCards({
  orgId,
  value,
  onChange,
}: {
  orgId: string;
  value: string;
  onChange: (role: string) => void;
}) {
  const { orgs, user } = useAuth();
  const org = orgs.find((entry) => entry.id === orgId);
  const { data, error } = useOrgRoles(orgId);
  // Without a license a person can keep a custom role but not get another one.
  const [savedValue] = useState(value);

  const options = [
    ...(["admin", "member"] as const).map((role) => ({
      assignment: { role },
      hint: ROLE_HINTS[role],
      id: role,
      name: roleName({ role }),
    })),
    ...(data?.roles ?? NO_ROLES)
      .filter((role) => data?.licensed || role.id === savedValue)
      .map((customRole) => ({
        assignment: { customRole, role: "member" as const },
        hint: permissionSummary(customRole.permissions),
        id: customRole.id,
        name: customRole.name,
        parentOrgName: customRole.parentOrgName,
      })),
  ].filter((option) =>
    canGiveRole(org, user?.isPlatformAdmin === true, option.assignment)
  );

  return (
    <div className="max-h-80 space-y-1.5 overflow-y-auto" role="radiogroup">
      {options.map((option) => (
        <label
          className={`flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 ${
            value === option.id
              ? "border-primary bg-primary/5"
              : "border-border bg-background"
          }`}
          key={option.id}
        >
          <input
            checked={value === option.id}
            className="size-3.5 shrink-0 accent-primary"
            name="member-role"
            onChange={() => onChange(option.id)}
            required
            type="radio"
            value={option.id}
          />
          <span className="min-w-0">
            <span className="block break-words font-medium text-sm">
              {option.name}
              {"parentOrgName" in option && option.parentOrgName ? (
                <span className="ml-1.5 font-normal text-muted-foreground">
                  {option.parentOrgName}
                </span>
              ) : null}
            </span>
            <span className="block text-muted-foreground text-xs">
              {option.hint}
            </span>
          </span>
        </label>
      ))}
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {formatError(error)}
        </p>
      ) : null}
    </div>
  );
}
