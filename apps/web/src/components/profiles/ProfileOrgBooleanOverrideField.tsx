import type {
  ProfileDetail,
  ProfileSummary,
  UpdateProfileRequest,
} from "@nakama/core/contract";
import { resolveProfileOrgBooleanOverride } from "@nakama/core/skills/profile-org-override";
import { Button } from "@nakama/ui/button";
import { Spinner } from "@nakama/ui/spinner";
import { Switch } from "@nakama/ui/switch";
import { toast } from "@nakama/ui/toast";
import { type ReactNode, useState } from "react";
import { ProfileAvatar } from "@/components/ProfileAvatar";
import { useAuth } from "@/context/use-auth";
import { useUpdateProfileMutation } from "@/hooks/use-resource-mutations";
import { formatError } from "@/lib/client";
import { canAdministerAgent } from "@/lib/org-roles";
import { isProfileOwner } from "@/lib/profiles";

type OverrideField = keyof Pick<
  UpdateProfileRequest,
  | "skillsWriteApproval"
  | "skillsPostTurnReview"
  | "skillsCuratorConsolidateEnabled"
>;

function toStoredOverride(value: boolean | null | undefined): boolean | null {
  if (value === true) {
    return true;
  }

  if (value === false) {
    return false;
  }

  return null;
}

export function SettingIcon({
  checked,
  children,
}: {
  checked: boolean;
  children: ReactNode;
}) {
  return (
    <span
      aria-hidden="true"
      className={`flex size-9 shrink-0 items-center justify-center rounded-lg transition-colors ${
        checked
          ? "bg-primary/10 text-primary"
          : "bg-muted text-muted-foreground"
      }`}
    >
      {children}
    </span>
  );
}

function BooleanOverrideSwitch({
  size = "sm",
  avatar,
  icon,
  busy,
  checked,
  disabled,
  id,
  label,
  description,
  overridden,
  onCheckedChange,
  onReset,
}: {
  size?: "default" | "sm";
  avatar?: ReactNode;
  icon?: ReactNode;
  busy: boolean;
  checked: boolean;
  disabled: boolean;
  id?: string;
  label: string;
  description?: string;
  overridden: boolean;
  onCheckedChange: (checked: boolean) => void;
  onReset: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <label
        className="flex min-w-0 items-center gap-3 text-balance font-medium text-foreground text-sm"
        htmlFor={id}
      >
        {avatar}
        {icon ? <SettingIcon checked={checked}>{icon}</SettingIcon> : null}
        <span className="min-w-0">
          <span className="block">{label}</span>
          {description ? (
            <span
              className="mt-1 block text-pretty font-normal text-muted-foreground text-xs"
              id={`${id}-description`}
            >
              {description}
            </span>
          ) : null}
        </span>
      </label>
      <div className="flex shrink-0 items-center gap-2">
        {overridden ? (
          <Button
            disabled={disabled || busy}
            onClick={onReset}
            size="xs"
            type="button"
            variant="ghost"
          >
            Use org default
          </Button>
        ) : null}
        {busy ? <Spinner /> : null}
        <Switch
          aria-describedby={description ? `${id}-description` : undefined}
          aria-label={label}
          checked={checked}
          disabled={disabled || busy}
          id={id}
          onCheckedChange={onCheckedChange}
          size={size}
        />
      </div>
    </div>
  );
}

export function ProfileOrgBooleanOverrideField({
  profile,
  disabled = false,
  field,
  icon,
  id,
  label,
  description,
  savedToast,
}: {
  disabled?: boolean;
  field: OverrideField;
  icon?: ReactNode;
  id: string;
  label: string;
  description?: string;
  profile: ProfileDetail;
  savedToast: string;
}) {
  return (
    <ProfileOrgBooleanOverrideFieldBody
      description={description}
      disabled={disabled}
      field={field}
      icon={icon}
      id={id}
      key={`${profile.id}:${field}:${String(profile[field])}`}
      label={label}
      profile={profile}
      savedToast={savedToast}
    />
  );
}

/** Org settings: one switch per profile. */
export function OrgSettingsProfileBooleanOverrideField({
  profiles,
  disabled = false,
  field,
  savedToast,
}: {
  disabled?: boolean;
  field: OverrideField;
  profiles: ProfileSummary[];
  savedToast: string;
}) {
  if (profiles.length === 0) {
    return null;
  }

  return (
    <ul className="divide-y divide-border">
      {profiles.map((profile) => (
        <li className="px-4 py-3" key={profile.id}>
          <OrgSettingsProfileOverrideSwitch
            disabled={disabled}
            field={field}
            key={`${profile.id}:${field}:${String(profile[field])}`}
            profile={profile}
            savedToast={savedToast}
          />
        </li>
      ))}
    </ul>
  );
}

function useProfileBooleanOverride(
  profile: ProfileDetail | ProfileSummary,
  field: OverrideField,
  savedToast: string
) {
  const { activeOrg, user } = useAuth();
  const updateMutation = useUpdateProfileMutation();

  const [override, setOverride] = useState<boolean | null>(() =>
    toStoredOverride(profile[field])
  );

  const busy = updateMutation.isPending;
  const orgOn = activeOrg?.[field] === true;
  const checked = resolveProfileOrgBooleanOverride(override, orgOn);
  const overridden = override !== null;

  async function persist(next: boolean | null) {
    const canEdit =
      canAdministerAgent(profile, activeOrg) ||
      isProfileOwner(profile, user?.id);

    if (profile.sharedAgent || !canEdit) {
      return;
    }

    const previous = override;
    setOverride(next);

    try {
      await updateMutation.mutateAsync({
        input: { [field]: next },
        profileId: profile.id,
      });
      toast(savedToast);
    } catch (err) {
      setOverride(previous);
      toast(formatError(err));
    }
  }

  return {
    busy,
    checked,
    overridden,
    persist,
    readOnly: Boolean(profile.sharedAgent),
  };
}

function OrgSettingsProfileOverrideSwitch({
  profile,
  disabled = false,
  field,
  savedToast,
}: {
  disabled?: boolean;
  field: OverrideField;
  profile: ProfileSummary;
  savedToast: string;
}) {
  const state = useProfileBooleanOverride(profile, field, savedToast);

  return (
    <BooleanOverrideSwitch
      avatar={
        <ProfileAvatar className="rounded-md" profile={profile} size="sm" />
      }
      busy={state.busy}
      checked={state.checked}
      disabled={disabled || state.readOnly}
      label={profile.name}
      onCheckedChange={(next) => {
        void state.persist(next);
      }}
      onReset={() => {
        void state.persist(null);
      }}
      overridden={state.overridden}
      size="sm"
    />
  );
}

function ProfileOrgBooleanOverrideFieldBody({
  profile,
  disabled = false,
  field,
  icon,
  id,
  label,
  description,
  savedToast,
}: {
  disabled?: boolean;
  field: OverrideField;
  icon?: ReactNode;
  id: string;
  label: string;
  description?: string;
  profile: ProfileDetail;
  savedToast: string;
}) {
  const state = useProfileBooleanOverride(profile, field, savedToast);

  return (
    <BooleanOverrideSwitch
      busy={state.busy}
      checked={state.checked}
      description={description}
      disabled={disabled || state.readOnly}
      icon={icon}
      id={id}
      label={label}
      onCheckedChange={(next) => {
        void state.persist(next);
      }}
      onReset={() => {
        void state.persist(null);
      }}
      overridden={state.overridden}
    />
  );
}
