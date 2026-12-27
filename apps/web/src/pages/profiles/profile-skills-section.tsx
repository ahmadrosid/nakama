import type {
  ProfileDetail,
  SkillSummary,
  SkillUsageSummary,
} from "@nakama/core/contract";
import { BUNDLED_SKILL_NAMES } from "@nakama/core/skills/bundled-names";
import { Button } from "@nakama/ui/button";
import { Delete02Icon } from "hugeicons-react";
import { useMemo } from "react";
import { useAuth } from "@/context/use-auth";
import { formatSessionRelativeTime } from "@/lib/chat-history";
import type { RemoveAssignmentTarget } from "@/pages/profiles/profiles-page.shared";

const bundledSkillNames = new Set<string>(BUNDLED_SKILL_NAMES);

const DAY_MS = 24 * 60 * 60 * 1000;

const EMPTY_SKILL_USAGE: SkillUsageSummary = {
  lastPatchedAt: null,
  lastUsedAt: null,
  lastViewedAt: null,
  patchCount: 0,
  useCount: 0,
  viewCount: 0,
};

function isBundledSkill(skill: SkillSummary): boolean {
  return skill.createdBy === "bundled" || bundledSkillNames.has(skill.name);
}

function skillUsage(skill: SkillSummary): SkillUsageSummary {
  return skill.usage ?? EMPTY_SKILL_USAGE;
}

function formatSkillUsageHint(skill: SkillSummary): string | null {
  const usage = skillUsage(skill);

  if (isBundledSkill(skill) && usage.useCount === 0 && !usage.lastUsedAt) {
    return null;
  }

  if (usage.useCount === 0 && !usage.lastUsedAt) {
    return "Never matched";
  }

  const lastLabel = usage.lastUsedAt
    ? formatSessionRelativeTime(usage.lastUsedAt)
    : "never";

  const useLabel = usage.useCount === 1 ? "use" : "uses";

  return `Last matched ${lastLabel} · ${usage.useCount} ${useLabel}`;
}

function isSkillUnused(skill: SkillSummary, staleAfterDays: number): boolean {
  if (isBundledSkill(skill)) {
    return false;
  }

  const usage = skillUsage(skill);

  if (!usage.lastUsedAt) {
    return usage.useCount === 0;
  }

  return (
    Date.now() - new Date(usage.lastUsedAt).getTime() >= staleAfterDays * DAY_MS
  );
}

function compareAssignedSkills(a: SkillSummary, b: SkillSummary): number {
  const aBundled = isBundledSkill(a);
  const bBundled = isBundledSkill(b);

  if (aBundled !== bBundled) {
    return aBundled ? 1 : -1;
  }

  return a.name.localeCompare(b.name);
}

function SkillStatusBadge({
  skill,
  staleAfterDays,
}: {
  skill: SkillSummary;
  staleAfterDays: number;
}) {
  if (isBundledSkill(skill) || !isSkillUnused(skill, staleAfterDays)) {
    return null;
  }

  return (
    <span className="shrink-0 rounded-full border border-border bg-muted px-2 py-0.5 font-medium text-2xs text-muted-foreground uppercase tracking-wide">
      Unused
    </span>
  );
}

function ProfileSkillRow({
  skill,
  busy,
  staleAfterDays,
  onViewDetail,
  onRemove,
}: {
  skill: SkillSummary;
  busy: boolean;
  staleAfterDays: number;
  onViewDetail: (skillId: string) => void;
  onRemove: (target: RemoveAssignmentTarget) => void;
}) {
  const usageHint = formatSkillUsageHint(skill);

  return (
    <li className="group flex items-center justify-between gap-2 px-4 py-3 hover:bg-muted/40">
      <button
        aria-label={`View details for ${skill.name}`}
        className="min-w-0 flex-1 text-left disabled:opacity-50"
        disabled={busy}
        onClick={() => onViewDetail(skill.id)}
        type="button"
      >
        <div className="flex min-w-0 items-center gap-2">
          <p className="truncate font-medium text-foreground text-sm leading-tight">
            {skill.name}
          </p>
          {skill.pluginId ? (
            <span className="shrink-0 text-muted-foreground text-xs">
              {skill.pluginId}
            </span>
          ) : null}
          <SkillStatusBadge skill={skill} staleAfterDays={staleAfterDays} />
        </div>
        {usageHint ? (
          <p className="mt-0.5 truncate text-muted-foreground text-xs">
            {usageHint}
          </p>
        ) : null}
      </button>
      <Button
        aria-label={`Delete ${skill.name}`}
        className="shrink-0 text-muted-foreground hover:text-destructive"
        disabled={busy}
        onClick={() =>
          onRemove({ id: skill.id, kind: "skill", name: skill.name })
        }
        size="icon-sm"
        type="button"
        variant="ghost"
      >
        <Delete02Icon aria-hidden className="size-4" />
      </Button>
    </li>
  );
}

function SkillGroupHeader({ label }: { label: string }) {
  return (
    <li className="border-border border-b bg-muted/20 px-3 py-1.5 font-medium text-muted-foreground text-xs">
      {label}
    </li>
  );
}

function ProfileSkillsToolbar({
  assignedCount,
  busy,
  canCreate,
  onCreateOpen,
  onAddOpen,
}: {
  assignedCount: number;
  busy: boolean;
  canCreate: boolean;
  onCreateOpen: () => void;
  onAddOpen: () => void;
}) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div>
        <h3 className="font-medium text-muted-foreground text-sm">Skills</h3>
        {assignedCount > 0 ? (
          <p className="type-body mt-1 text-xs">{assignedCount} assigned</p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          disabled={busy || !canCreate}
          onClick={onCreateOpen}
          size="sm"
          type="button"
          variant="outline"
        >
          Create skill
        </Button>
        <Button
          disabled={busy}
          onClick={onAddOpen}
          size="sm"
          type="button"
          variant="outline"
        >
          Add skill
        </Button>
      </div>
    </div>
  );
}

function AssignedSkillsLists({
  customSkills,
  bundledSkills,
  busy,
  staleAfterDays,
  onViewDetail,
  onRemove,
}: {
  customSkills: SkillSummary[];
  bundledSkills: SkillSummary[];
  busy: boolean;
  staleAfterDays: number;
  onViewDetail: (skillId: string) => void;
  onRemove: (target: RemoveAssignmentTarget) => void;
}) {
  const showGroupHeaders = customSkills.length > 0 && bundledSkills.length > 0;

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      {customSkills.length > 0 ? (
        <ul className="divide-y divide-border">
          {showGroupHeaders ? <SkillGroupHeader label="Your skills" /> : null}
          {customSkills.map((skill) => (
            <ProfileSkillRow
              busy={busy}
              key={skill.id}
              onRemove={onRemove}
              onViewDetail={onViewDetail}
              skill={skill}
              staleAfterDays={staleAfterDays}
            />
          ))}
        </ul>
      ) : null}
      {bundledSkills.length > 0 ? (
        <ul
          className={
            customSkills.length > 0
              ? "divide-y divide-border border-border border-t"
              : "divide-y divide-border"
          }
        >
          {showGroupHeaders || customSkills.length === 0 ? (
            <SkillGroupHeader label="Built-in skills" />
          ) : null}
          {bundledSkills.map((skill) => (
            <ProfileSkillRow
              busy={busy}
              key={skill.id}
              onRemove={onRemove}
              onViewDetail={onViewDetail}
              skill={skill}
              staleAfterDays={staleAfterDays}
            />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function ProfileSkillsContent({
  allSkillsEmpty,
  assignedEmpty,
  customSkills,
  bundledSkills,
  busy,
  staleAfterDays,
  onViewDetail,
  onRemove,
}: {
  allSkillsEmpty: boolean;
  assignedEmpty: boolean;
  customSkills: SkillSummary[];
  bundledSkills: SkillSummary[];
  busy: boolean;
  staleAfterDays: number;
  onViewDetail: (skillId: string) => void;
  onRemove: (target: RemoveAssignmentTarget) => void;
}) {
  if (allSkillsEmpty) {
    return (
      <p className="type-body text-muted-foreground text-xs">
        Create one above, or add{" "}
        <code className="rounded bg-muted px-1 py-0.5">SKILL.md</code> folders
        to <code className="rounded bg-muted px-1 py-0.5">agent/skills</code>.
      </p>
    );
  }

  if (assignedEmpty) {
    return null;
  }

  return (
    <AssignedSkillsLists
      bundledSkills={bundledSkills}
      busy={busy}
      customSkills={customSkills}
      onRemove={onRemove}
      onViewDetail={onViewDetail}
      staleAfterDays={staleAfterDays}
    />
  );
}

export function ProfileSkillsSection({
  detail,
  busy,
  canCreate,
  allSkills,
  onCreateOpen,
  onAddOpen,
  onViewDetail,
  onRemove,
}: {
  detail: ProfileDetail;
  busy: boolean;
  canCreate: boolean;
  allSkills: SkillSummary[];
  onCreateOpen: () => void;
  onAddOpen: () => void;
  onViewDetail: (skillId: string) => void;
  onRemove: (target: RemoveAssignmentTarget) => void;
}) {
  const { activeOrg } = useAuth();
  const staleAfterDays = activeOrg?.skillsCuratorStaleAfterDays ?? 30;

  const sortedSkills = useMemo(
    () => detail.skills.toSorted(compareAssignedSkills),
    [detail.skills]
  );

  const customSkills = useMemo(
    () => sortedSkills.filter((skill) => !isBundledSkill(skill)),
    [sortedSkills]
  );

  const bundledSkills = useMemo(
    () => sortedSkills.filter((skill) => isBundledSkill(skill)),
    [sortedSkills]
  );

  return (
    <div className="pt-5">
      <ProfileSkillsToolbar
        assignedCount={detail.skills.length}
        busy={busy}
        canCreate={canCreate}
        onAddOpen={onAddOpen}
        onCreateOpen={onCreateOpen}
      />
      <ProfileSkillsContent
        allSkillsEmpty={allSkills.length === 0 && detail.skills.length === 0}
        assignedEmpty={detail.skills.length === 0}
        bundledSkills={bundledSkills}
        busy={busy}
        customSkills={customSkills}
        onRemove={onRemove}
        onViewDetail={onViewDetail}
        staleAfterDays={staleAfterDays}
      />
    </div>
  );
}
