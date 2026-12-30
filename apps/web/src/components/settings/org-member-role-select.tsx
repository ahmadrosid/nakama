export interface RoleOption {
  hint: string;
  id: string;
  name: string;
  /** Shown after the name. */
  source?: string;
}

// oxlint-disable-next-line react-doctor/only-export-components -- The enterprise build imports it from this file.
export const BUILT_IN_ROLES: readonly RoleOption[] = [
  { hint: "Manages members and settings", id: "admin", name: "Admin" },
  { hint: "Chats and uses agents", id: "member", name: "Member" },
];

export function OrgMemberRoleCards({
  options,
  value,
  onChange,
}: {
  options: readonly RoleOption[];
  value: string;
  onChange: (id: string) => void;
}) {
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
              {option.source ? (
                <span className="ml-1.5 font-normal text-muted-foreground">
                  {option.source}
                </span>
              ) : null}
            </span>
            <span className="block text-muted-foreground text-xs">
              {option.hint}
            </span>
          </span>
        </label>
      ))}
    </div>
  );
}
