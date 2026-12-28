// SPDX-License-Identifier: Elastic-2.0
import { Switch } from "@nakama/ui/switch";
import { useAuth } from "@/context/use-auth";
import { useOrganizationOverview, useOrgRoles } from "@/hooks/use-org-members";

/** Gives the person's role in every team too. `saved` is what they have now. */
export function AllTeamsSwitch({
  checked,
  onChange,
  orgId,
  role,
  saved,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  orgId: string;
  role: string;
  saved: boolean;
}) {
  const { orgs, user } = useAuth();
  const org = orgs.find((entry) => entry.id === orgId);
  // Same rule as the server: a full admin of a parent, for a member.
  const canUse = org?.role === "admin" || user?.isPlatformAdmin === true;
  const isOpen = canUse && !org?.parentOrgId && role !== "admin";
  const roles = useOrgRoles(isOpen ? orgId : null);
  const overview = useOrganizationOverview(isOpen ? orgId : null, null);
  const hasTeams = (overview.data?.teams.length ?? 0) > 0;

  // Without a license the access can only be taken away.
  if (!(isOpen && (saved || (roles.data?.licensed && hasTeams)))) {
    return null;
  }

  return (
    <div className="flex h-10 items-center justify-between gap-3 rounded-xl border border-border px-3 text-sm">
      Also in every team
      <Switch
        aria-label="Also in every team"
        checked={checked}
        onCheckedChange={onChange}
        size="sm"
      />
    </div>
  );
}
