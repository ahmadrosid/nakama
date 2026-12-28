// SPDX-License-Identifier: Elastic-2.0
import {
  type CustomOrgRole,
  MAX_ORG_ROLE_NAME_LENGTH,
  MEMBER_PERMISSIONS,
  ORG_PERMISSIONS,
  type OrgMemberSummary,
  type OrgPermission,
  type UserOrgSummary,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@nakama/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { Input } from "@nakama/ui/input";
import { Spinner } from "@nakama/ui/spinner";
import { Switch } from "@nakama/ui/switch";
import { Delete02Icon, Edit03Icon, MoreHorizontalIcon } from "hugeicons-react";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { LicenseRow } from "@/ee/LicenseRow";
import {
  useDeleteOrgRole,
  useOrgInvites,
  useOrgJoinRequests,
  useOrgRoles,
  useSaveOrgRole,
} from "@/hooks/use-org-members";
import { formatError } from "@/lib/client";
import {
  PERMISSION_GROUPS,
  PERMISSION_LABELS,
  permissionSummary,
  roleChoice,
} from "@/lib/org-roles";

const BUILT_IN_ROLES = [
  { id: "admin", name: "Admin", permissions: [...ORG_PERMISSIONS] },
  { id: "member", name: "Member", permissions: [...MEMBER_PERMISSIONS] },
];

export function useCanCreateRoles(
  org: Partial<Pick<UserOrgSummary, "id" | "role">> | null
): boolean {
  const { data } = useOrgRoles(org?.role === "admin" && org.id ? org.id : null);

  return data?.licensed === true;
}

export function OrgRolesPanel({
  orgId,
  members,
  creating,
  onCreatingChange,
}: {
  orgId: string;
  members: OrgMemberSummary[];
  creating: boolean;
  onCreatingChange: (open: boolean) => void;
}) {
  const { data, error, isLoading } = useOrgRoles(orgId);
  const [editing, setEditing] = useState<CustomOrgRole | null>(null);
  const [deleting, setDeleting] = useState<CustomOrgRole | null>(null);

  const people = new Map<string, number>();

  for (const member of members) {
    const role = roleChoice(member);
    people.set(role, (people.get(role) ?? 0) + 1);
  }

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 px-4 py-2 text-muted-foreground text-sm">
        <Spinner />
        Loading roles…
      </div>
    );
  }

  return (
    <>
      {data && !data.licensed ? <LicenseRow /> : null}
      <table aria-label="Roles" className="w-full table-fixed text-sm">
        <thead>
          <tr className="border-border border-b bg-muted/30 text-left text-muted-foreground text-xs">
            <th className="px-4 py-2 font-medium">Role</th>
            <th className="w-16 px-2 py-2 font-medium sm:w-28">People</th>
            <th className="w-12 px-2 py-2">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {BUILT_IN_ROLES.map((role) => (
            <RoleRow
              key={role.id}
              people={people.get(role.id) ?? 0}
              role={role}
            />
          ))}
          {data?.roles.map((role) => (
            <RoleRow
              key={role.id}
              people={people.get(role.id) ?? 0}
              role={role}
            >
              {role.parentOrgName ? null : (
                <RoleActions
                  name={role.name}
                  onDelete={() => setDeleting(role)}
                  onEdit={data.licensed ? () => setEditing(role) : undefined}
                />
              )}
            </RoleRow>
          ))}
        </tbody>
      </table>
      {error ? (
        <p className="px-4 py-3 text-destructive text-sm" role="alert">
          {formatError(error)}
        </p>
      ) : null}
      {creating || editing ? (
        <RoleDialog
          key={editing?.id ?? "new"}
          onClose={() => {
            setEditing(null);
            onCreatingChange(false);
          }}
          orgId={orgId}
          role={editing}
        />
      ) : null}
      {deleting ? (
        <DeleteRoleDialog
          members={members}
          onClose={() => setDeleting(null)}
          orgId={orgId}
          role={deleting}
        />
      ) : null}
    </>
  );
}

function RoleRow({
  children,
  people,
  role,
}: {
  children?: ReactNode;
  people: number;
  role: CustomOrgRole;
}) {
  return (
    <tr>
      <td className="px-4 py-3 align-middle">
        <p className="break-words text-foreground">
          {role.name}
          {role.parentOrgName ? (
            <span className="ml-1.5 text-muted-foreground">
              {role.parentOrgName}
            </span>
          ) : null}
        </p>
        <p className="text-muted-foreground">
          {permissionSummary(role.permissions)}
        </p>
      </td>
      <td className="px-2 py-3 align-middle tabular-nums">{people}</td>
      <td className="px-2 py-3 text-right align-middle">{children}</td>
    </tr>
  );
}

function RoleActions({
  name,
  onDelete,
  onEdit,
}: {
  name: string;
  onDelete: () => void;
  onEdit?: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={`Actions for ${name}`}
            className="text-muted-foreground"
            size="icon-sm"
            type="button"
            variant="ghost"
          />
        }
      >
        <MoreHorizontalIcon aria-hidden className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {onEdit ? (
          <DropdownMenuItem aria-label={`Edit ${name}`} onClick={onEdit}>
            <Edit03Icon aria-hidden />
            Edit
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem
          aria-label={`Delete ${name}`}
          onClick={onDelete}
          variant="destructive"
        >
          <Delete02Icon aria-hidden />
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function without<T>(values: ReadonlySet<T>, value: T): Set<T> {
  const next = new Set(values);
  next.delete(value);

  return next;
}

function RoleDialog({
  orgId,
  role,
  onClose,
}: {
  orgId: string;
  role: CustomOrgRole | null;
  onClose: () => void;
}) {
  const save = useSaveOrgRole(orgId);
  const nameId = useId();
  const [name, setName] = useState(role?.name ?? "");

  const [permissions, setPermissions] = useState<ReadonlySet<OrgPermission>>(
    () => new Set(role?.permissions ?? MEMBER_PERMISSIONS)
  );

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    save.mutate(
      {
        request: { name: name.trim(), permissions: [...permissions] },
        roleId: role?.id,
      },
      { onSuccess: onClose }
    );
  }

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!(open || save.isPending)) {
          onClose();
        }
      }}
      open
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{role ? "Edit role" : "New role"}</DialogTitle>
        </DialogHeader>
        <form className="space-y-4" onSubmit={handleSubmit}>
          <div>
            <label
              className="mb-1.5 block font-medium text-sm"
              htmlFor={nameId}
            >
              Name
            </label>
            <Input
              className="h-10 rounded-xl"
              id={nameId}
              maxLength={MAX_ORG_ROLE_NAME_LENGTH}
              onChange={(event) => setName(event.target.value)}
              required
              value={name}
            />
          </div>
          {PERMISSION_GROUPS.map((group) => (
            <fieldset key={group.label}>
              <legend className="mb-1.5 font-medium text-sm">
                {group.label}
              </legend>
              <div className="divide-y divide-border rounded-xl border border-border">
                {group.permissions.map((permission) => (
                  <div
                    className="flex h-10 items-center justify-between gap-3 px-3 text-sm"
                    key={permission}
                  >
                    {PERMISSION_LABELS[permission]}
                    <Switch
                      aria-label={PERMISSION_LABELS[permission]}
                      checked={permissions.has(permission)}
                      disabled={save.isPending}
                      onCheckedChange={(checked) =>
                        setPermissions((current) =>
                          checked
                            ? new Set([...current, permission])
                            : without(current, permission)
                        )
                      }
                      size="sm"
                    />
                  </div>
                ))}
              </div>
            </fieldset>
          ))}
          {save.error ? (
            <p className="text-destructive text-sm" role="alert">
              {formatError(save.error)}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              disabled={save.isPending}
              onClick={onClose}
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            <Button disabled={save.isPending || !name.trim()} type="submit">
              {save.isPending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DeleteRoleDialog({
  orgId,
  role,
  members,
  onClose,
}: {
  orgId: string;
  role: CustomOrgRole;
  members: OrgMemberSummary[];
  onClose: () => void;
}) {
  const remove = useDeleteOrgRole(orgId);
  const invites = useOrgInvites(orgId);
  const requests = useOrgJoinRequests(orgId);

  const holders = [
    ...members.map((member) => ({
      ...member,
      id: member.userId,
      name: member.name?.trim() || member.email,
    })),
    ...(invites.data?.invites ?? []).map((invite) => ({
      ...invite,
      name: "Invited",
    })),
    ...(requests.data?.requests ?? []).map((request) => ({
      ...request,
      id: request.userId,
      name: "Waiting for approval",
    })),
  ].filter((entry) => entry.customRole?.id === role.id);

  const error = remove.error ?? invites.error ?? requests.error;

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!(open || remove.isPending)) {
          onClose();
        }
      }}
      open
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="break-words">Delete {role.name}?</DialogTitle>
          {holders.length > 0 ? (
            <DialogDescription>
              {holders.length === 1
                ? "1 person has this role."
                : `${holders.length} people have this role.`}{" "}
              Give them another role first.
            </DialogDescription>
          ) : null}
        </DialogHeader>
        {holders.length > 0 ? (
          <ul className="max-h-64 divide-y divide-border overflow-y-auto rounded-xl border border-border text-sm">
            {holders.map((holder) => (
              <li
                className="flex items-center justify-between gap-3 px-3 py-2.5"
                key={holder.id}
              >
                <span className="min-w-0 truncate">{holder.name}</span>
                <span className="min-w-0 truncate text-muted-foreground">
                  {holder.email}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        {error ? (
          <p className="text-destructive text-sm" role="alert">
            {formatError(error)}
          </p>
        ) : null}
        <DialogFooter>
          <Button
            disabled={remove.isPending}
            onClick={onClose}
            type="button"
            variant="outline"
          >
            Cancel
          </Button>
          <Button
            disabled={
              remove.isPending ||
              holders.length > 0 ||
              invites.isLoading ||
              requests.isLoading
            }
            onClick={() => remove.mutate(role.id, { onSuccess: onClose })}
            type="button"
            variant="destructive"
          >
            {remove.isPending ? <Spinner className="size-4" /> : "Delete"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
