import type { OrgMemberSummary } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { LockIcon } from "hugeicons-react";
import {
  BUILT_IN_ROLES,
  OrgMemberRoleCards,
} from "@/components/settings/org-member-role-select";
import type { OrgAccess, OrgRoleChoice } from "@/lib/org-roles";

// The enterprise build replaces this file.

const GET_LICENSE_URL = `mailto:contact@withnakama.com?subject=${encodeURIComponent("Nakama Enterprise license")}`;

export function RolesTab(_props: {
  members: OrgMemberSummary[];
  orgId: string;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <p className="flex items-center gap-2 font-medium text-foreground text-sm">
        <LockIcon
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground"
        />
        Custom roles need Nakama Enterprise
      </p>
      <Button
        nativeButton={false}
        render={<a href={GET_LICENSE_URL}>Get a license</a>}
        role="link"
        size="sm"
      />
    </div>
  );
}

/** `member` is the person who gets the role; left out for a new one. */
export function RolePicker({
  onChange,
  value,
}: {
  member?: OrgMemberSummary | null;
  onChange: (choice: OrgRoleChoice) => void;
  orgId: string;
  value: OrgRoleChoice;
}) {
  return (
    <OrgMemberRoleCards
      onChange={(role) =>
        onChange({ role: role === "admin" ? "admin" : "member" })
      }
      options={BUILT_IN_ROLES}
      value={value.role}
    />
  );
}

export function MemberExtras(_props: { member: OrgMemberSummary }) {
  return null;
}

// oxlint-disable-next-line react-doctor/only-export-components -- The enterprise build replaces this file, so its check must stay here.
export function canEditMember(
  _org: OrgAccess,
  _isPlatformAdmin: boolean,
  _member: OrgMemberSummary
): boolean {
  return true;
}
