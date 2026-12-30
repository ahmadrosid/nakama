import type {
  InstallSkillRequest,
  SkillSummary,
  SkillsMarketplaceSkill,
} from "@nakama/core/contract";
import { BUNDLED_SKILL_NAMES } from "@nakama/core/skills/bundled-names";
import { Button } from "@nakama/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@nakama/ui/dialog";
import { Input } from "@nakama/ui/input";
import { Spinner } from "@nakama/ui/spinner";
import { useQuery } from "@tanstack/react-query";
import { Delete02Icon } from "hugeicons-react";
import { type ChangeEvent, type SubmitEvent, useEffect, useState } from "react";
import { useAuth } from "@/context/use-auth";
import {
  useAgentBrowserSettings,
  useInstallAgentBrowser,
} from "@/hooks/use-agent-browser-settings";
import { isPluginOwned } from "@/hooks/use-plugins";
import { client, formatError } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";

const bundledNames = new Set<string>(BUNDLED_SKILL_NAMES);

interface AddSkillDialogProps {
  assignedSkillIds: ReadonlySet<string>;
  bashAssigned: boolean;
  busy: boolean;
  onAssign: (skillId: string) => Promise<void>;
  onAssignBash: () => Promise<void>;
  onDelete?: (skillId: string) => Promise<void>;
  /** Left out for a person who may only pick from the organization's skills. */
  onInstall?: (request: InstallSkillRequest) => Promise<void>;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  orgId: string | null;
  profileId: string | null;
  skills: SkillSummary[];
  skillsError: unknown;
  skillsLoading: boolean;
}

export function AddSkillDialog({
  open,
  busy,
  profileId,
  orgId,
  onOpenChange,
  onInstall,
  onAssign,
  onAssignBash,
  onDelete,
  skills,
  assignedSkillIds,
  bashAssigned,
  skillsLoading,
  skillsError,
}: AddSkillDialogProps) {
  const [running, setRunning] = useState(false);

  return (
    <Dialog
      onOpenChange={(nextOpen) => {
        if (!(busy || running)) {
          onOpenChange(nextOpen);
        }
      }}
      open={open}
    >
      {open ? (
        <AddSkillDialogContent
          assignedSkillIds={assignedSkillIds}
          bashAssigned={bashAssigned}
          busy={busy}
          key={`${orgId}:${profileId}`}
          onAssign={onAssign}
          onAssignBash={onAssignBash}
          onDelete={onDelete}
          onInstall={onInstall}
          onOpenChange={onOpenChange}
          open={open}
          orgId={orgId}
          profileId={profileId}
          running={running}
          setRunning={setRunning}
          skills={skills}
          skillsError={skillsError}
          skillsLoading={skillsLoading}
        />
      ) : null}
    </Dialog>
  );
}

function OrganizationSkills({
  assignedSkillIds,
  bashAssigned,
  disabled,
  onAssign,
  onAssignBash,
  onDelete,
  onOpenChange,
  orgId,
  profileId,
  setRunning,
  skills,
  skillsError,
  skillsLoading,
}: Pick<
  AddSkillDialogProps,
  | "assignedSkillIds"
  | "bashAssigned"
  | "onAssign"
  | "onAssignBash"
  | "onDelete"
  | "onOpenChange"
  | "orgId"
  | "profileId"
  | "skills"
  | "skillsError"
  | "skillsLoading"
> & {
  disabled: boolean;
  setRunning: (running: boolean) => void;
}) {
  const { user } = useAuth();
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [added, setAdded] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<SkillSummary | null>(null);
  const [installProgress, setInstallProgress] = useState<string | null>(null);

  const { data: browserStatus } = useAgentBrowserSettings(
    skills.some((skill) => skill.name === "agent-browser")
  );

  const browserInstall = useInstallAgentBrowser();
  const busy = disabled || browserInstall.isPending;

  const visibleSkills = skills.filter(
    (skill) => skill.orgId == null || skill.orgId === orgId
  );

  const results = visibleSkills.filter((skill) =>
    `${skill.name} ${skill.description}`
      .toLowerCase()
      .includes(search.toLowerCase().trim())
  );

  const browserNeedsInstall = browserStatus?.ready !== true;

  function isAdded(skillId: string) {
    return assignedSkillIds.has(skillId) || added.has(skillId);
  }

  function toggle(skillId: string) {
    if (busy || isAdded(skillId)) {
      return;
    }

    setSelected((current) =>
      current.includes(skillId)
        ? current.filter((id) => id !== skillId)
        : [...current, skillId]
    );
    setError(null);
  }

  async function addSelected() {
    if (busy || !profileId || selected.length === 0) {
      return;
    }

    setRunning(true);
    setError(null);

    try {
      for (const skillId of selected) {
        if (isAdded(skillId)) {
          setSelected((current) => current.filter((id) => id !== skillId));
          continue;
        }

        // oxlint-disable-next-line react-doctor/async-await-in-loop -- Stop on failure and keep later skills selected.
        await onAssign(skillId);
        setAdded((current) => new Set([...current, skillId]));
        setSelected((current) => current.filter((id) => id !== skillId));
      }

      onOpenChange(false);
    } catch (cause) {
      setError(formatError(cause));
    } finally {
      setRunning(false);
    }
  }

  async function confirmDelete() {
    if (!(pendingDelete && onDelete) || busy) {
      return;
    }

    setRunning(true);
    setError(null);

    try {
      await onDelete(pendingDelete.id);
      setSelected((current) => current.filter((id) => id !== pendingDelete.id));
      setPendingDelete(null);
    } catch (cause) {
      setError(formatError(cause));
    } finally {
      setRunning(false);
    }
  }

  async function addBash() {
    if (busy) {
      return;
    }

    setRunning(true);
    setError(null);

    try {
      await onAssignBash();
    } catch (cause) {
      setError(formatError(cause));
    } finally {
      setRunning(false);
    }
  }

  async function installBrowser() {
    if (busy || !bashAssigned || user?.isPlatformAdmin !== true) {
      return;
    }

    setRunning(true);
    setError(null);
    setInstallProgress(null);

    try {
      const status = await browserInstall.mutateAsync({
        onProgress: setInstallProgress,
      });

      if (!status.ready) {
        setError(status.statusMessage ?? "agent-browser is not ready.");
      }
    } catch (cause) {
      setError(formatError(cause));
    } finally {
      setRunning(false);
      setInstallProgress(null);
    }
  }

  return (
    <div className="space-y-4">
      {pendingDelete ? (
        <div className="space-y-4">
          <DialogHeader>
            <DialogTitle>Delete skill?</DialogTitle>
            <DialogDescription>
              Delete "{pendingDelete.name}" from the library? This removes it
              from every profile.
            </DialogDescription>
          </DialogHeader>
          {error ? (
            <p className="text-destructive text-sm" role="alert">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              disabled={busy}
              onClick={() => setPendingDelete(null)}
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              disabled={busy}
              onClick={() => void confirmDelete()}
              variant="destructive"
            >
              Delete
            </Button>
          </DialogFooter>
        </div>
      ) : (
        <>
          <Input
            aria-label="Search skills"
            disabled={busy}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search skills..."
            value={search}
          />
          <OrganizationSkillList
            bashAssigned={bashAssigned}
            browserNeedsInstall={browserNeedsInstall}
            busy={busy}
            canInstallBrowser={user?.isPlatformAdmin === true}
            isAdded={isAdded}
            onAddBash={addBash}
            onDelete={onDelete}
            onInstallBrowser={installBrowser}
            onRequestDelete={setPendingDelete}
            onToggle={toggle}
            results={results}
            selectedSkillIds={new Set(selected)}
            skillsError={skillsError}
            skillsLoading={skillsLoading}
            visibleSkillCount={visibleSkills.length}
          />
          {installProgress ? (
            <p className="break-all text-muted-foreground text-xs">
              {installProgress}
            </p>
          ) : null}
          {error ? (
            <p className="text-destructive text-sm" role="alert">
              {error}
            </p>
          ) : null}
          <DialogFooter className="gap-3 border-t-0 bg-transparent pt-0">
            <Button
              disabled={busy}
              onClick={() => onOpenChange(false)}
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              disabled={busy || !profileId || selected.length === 0}
              onClick={() => void addSelected()}
              type="button"
            >
              {busy && selected.length > 0 ? (
                <Spinner className="size-4" />
              ) : (
                `Add ${selected.length} skill${selected.length === 1 ? "" : "s"}`
              )}
            </Button>
          </DialogFooter>
        </>
      )}
    </div>
  );
}

function OrganizationSkillList({
  bashAssigned,
  browserNeedsInstall,
  busy,
  canInstallBrowser,
  isAdded,
  onAddBash,
  onDelete,
  onInstallBrowser,
  onRequestDelete,
  onToggle,
  results,
  selectedSkillIds,
  skillsError,
  skillsLoading,
  visibleSkillCount,
}: {
  bashAssigned: boolean;
  browserNeedsInstall: boolean;
  busy: boolean;
  canInstallBrowser: boolean;
  isAdded: (skillId: string) => boolean;
  onAddBash: () => Promise<void>;
  onDelete?: (skillId: string) => Promise<void>;
  onInstallBrowser: () => Promise<void>;
  onRequestDelete: (skill: SkillSummary) => void;
  onToggle: (skillId: string) => void;
  results: SkillSummary[];
  selectedSkillIds: ReadonlySet<string>;
  skillsError: unknown;
  skillsLoading: boolean;
  visibleSkillCount: number;
}) {
  return (
    <div className="max-h-72 overflow-y-auto rounded-md border border-border">
      {skillsLoading ? (
        <p className="p-4 text-muted-foreground text-sm">Loading skills...</p>
      ) : null}
      {!skillsLoading && skillsError ? (
        <p className="p-4 text-destructive text-sm" role="alert">
          Could not load skills. Try again.
        </p>
      ) : null}
      {!(skillsLoading || skillsError) && visibleSkillCount === 0 ? (
        <p className="p-4 text-muted-foreground text-sm">
          No organization skills yet. Use Install new.
        </p>
      ) : null}
      {!(skillsLoading || skillsError) &&
      visibleSkillCount > 0 &&
      results.length === 0 ? (
        <p className="p-4 text-muted-foreground text-sm">No skills found.</p>
      ) : null}
      {skillsLoading || skillsError
        ? null
        : results.map((skill) => (
            <OrganizationSkillRow
              bashAssigned={bashAssigned}
              browserNeedsInstall={browserNeedsInstall}
              busy={busy}
              canInstallBrowser={canInstallBrowser}
              isAdded={isAdded(skill.id)}
              key={skill.id}
              onAddBash={onAddBash}
              onDelete={onDelete}
              onInstallBrowser={onInstallBrowser}
              onRequestDelete={onRequestDelete}
              onToggle={onToggle}
              selected={selectedSkillIds.has(skill.id)}
              skill={skill}
            />
          ))}
    </div>
  );
}

function OrganizationSkillRow({
  bashAssigned,
  browserNeedsInstall,
  busy,
  canInstallBrowser,
  isAdded,
  onAddBash,
  onDelete,
  onInstallBrowser,
  onRequestDelete,
  onToggle,
  selected,
  skill,
}: {
  bashAssigned: boolean;
  browserNeedsInstall: boolean;
  busy: boolean;
  canInstallBrowser: boolean;
  isAdded: boolean;
  onAddBash: () => Promise<void>;
  onDelete?: (skillId: string) => Promise<void>;
  onInstallBrowser: () => Promise<void>;
  onRequestDelete: (skill: SkillSummary) => void;
  onToggle: (skillId: string) => void;
  selected: boolean;
  skill: SkillSummary;
}) {
  const isBrowser = skill.name === "agent-browser";
  const needsBash = isBrowser && !bashAssigned;
  const needsInstall = isBrowser && browserNeedsInstall;
  const description = skill.description.trim();

  return (
    <div className="flex items-center gap-3 border-border border-b px-3 py-3 last:border-b-0">
      <label className="flex min-w-0 flex-1 items-start gap-3">
        <input
          aria-label={`Add ${skill.name}`}
          checked={selected || isAdded}
          className="mt-1"
          disabled={busy || isAdded || needsBash || needsInstall}
          onChange={() => onToggle(skill.id)}
          type="checkbox"
        />
        <span className="min-w-0">
          <span className="block font-medium text-sm">{skill.name}</span>
          {description &&
          description.toLowerCase() !== skill.name.toLowerCase() ? (
            <span className="block text-muted-foreground text-xs">
              {description}
            </span>
          ) : null}
        </span>
      </label>
      {isAdded ? (
        <span className="text-muted-foreground text-xs">Added</span>
      ) : null}
      <OrganizationSkillActions
        busy={busy}
        canInstallBrowser={canInstallBrowser}
        isAdded={isAdded}
        needsBash={needsBash}
        needsInstall={needsInstall}
        onAddBash={onAddBash}
        onDelete={onDelete}
        onInstallBrowser={onInstallBrowser}
        onRequestDelete={onRequestDelete}
        skill={skill}
      />
    </div>
  );
}

function OrganizationSkillActions({
  busy,
  canInstallBrowser,
  isAdded,
  needsBash,
  needsInstall,
  onAddBash,
  onDelete,
  onInstallBrowser,
  onRequestDelete,
  skill,
}: {
  busy: boolean;
  canInstallBrowser: boolean;
  isAdded: boolean;
  needsBash: boolean;
  needsInstall: boolean;
  onAddBash: () => Promise<void>;
  onDelete?: (skillId: string) => Promise<void>;
  onInstallBrowser: () => Promise<void>;
  onRequestDelete: (skill: SkillSummary) => void;
  skill: SkillSummary;
}) {
  const canDelete = Boolean(
    onDelete &&
    canInstallBrowser &&
    !bundledNames.has(skill.name) &&
    !isPluginOwned(skill)
  );

  return (
    <>
      {needsBash ? (
        <Button
          disabled={busy}
          onClick={() => void onAddBash()}
          size="xs"
          type="button"
          variant="outline"
        >
          Add bash
        </Button>
      ) : null}
      {!needsBash && needsInstall && canInstallBrowser ? (
        <Button
          disabled={busy}
          onClick={() => void onInstallBrowser()}
          size="xs"
          type="button"
          variant="outline"
        >
          Install
        </Button>
      ) : null}
      {onDelete ? (
        <Button
          aria-label={`Delete ${skill.name} from library`}
          disabled={busy || !canDelete || isAdded}
          onClick={() => onRequestDelete(skill)}
          size="icon-sm"
          title={
            isAdded
              ? "Remove this skill from the profile before deleting it"
              : undefined
          }
          type="button"
          variant="ghost"
        >
          <Delete02Icon aria-hidden className="size-4" />
        </Button>
      ) : null}
    </>
  );
}

function AddSkillDialogContent({
  busy,
  profileId,
  orgId,
  onOpenChange,
  onInstall,
  onAssign,
  onAssignBash,
  onDelete,
  skills,
  assignedSkillIds,
  bashAssigned,
  skillsLoading,
  skillsError,
  running,
  setRunning,
}: AddSkillDialogProps & {
  running: boolean;
  setRunning: (running: boolean) => void;
}) {
  const [tab, setTab] = useState<"organization" | "install">("organization");
  const locked = busy || running;

  return (
    <DialogContent className="gap-5 p-6 sm:max-w-xl" showCloseButton={!locked}>
      <DialogHeader>
        <DialogTitle>Add skill</DialogTitle>
      </DialogHeader>
      {onInstall ? (
        <div
          aria-label="Add skill source"
          className="flex gap-2"
          role="tablist"
        >
          <Button
            aria-selected={tab === "organization"}
            disabled={locked}
            onClick={() => setTab("organization")}
            role="tab"
            type="button"
            variant={tab === "organization" ? "default" : "outline"}
          >
            From organization
          </Button>
          <Button
            aria-selected={tab === "install"}
            disabled={locked}
            onClick={() => setTab("install")}
            role="tab"
            type="button"
            variant={tab === "install" ? "default" : "outline"}
          >
            Install new
          </Button>
        </div>
      ) : null}
      {tab === "organization" || !onInstall ? (
        <OrganizationSkills
          assignedSkillIds={assignedSkillIds}
          bashAssigned={bashAssigned}
          disabled={locked}
          onAssign={onAssign}
          onAssignBash={onAssignBash}
          onDelete={onDelete}
          onOpenChange={onOpenChange}
          orgId={orgId}
          profileId={profileId}
          setRunning={setRunning}
          skills={skills}
          skillsError={skillsError}
          skillsLoading={skillsLoading}
        />
      ) : (
        <InstallSkillForm
          bashAssigned={bashAssigned}
          busy={locked}
          onOpenChange={onOpenChange}
          onSubmit={onInstall}
          profileId={profileId}
          setRunning={setRunning}
        />
      )}
    </DialogContent>
  );
}

async function zipToBase64(zip: File) {
  const bytes = new Uint8Array(await zip.arrayBuffer());
  let binary = "";

  for (let index = 0; index < bytes.length; index += 32_768) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 32_768));
  }

  return btoa(binary);
}

function InstallSkillForm({
  bashAssigned,
  busy,
  profileId,
  onOpenChange,
  onSubmit,
  setRunning,
}: {
  bashAssigned: boolean;
  busy: boolean;
  profileId: string | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (request: InstallSkillRequest) => Promise<void>;
  setRunning: (running: boolean) => void;
}) {
  const [method, setMethod] = useState<
    "command" | "github" | "marketplace" | "upload"
  >("marketplace");

  const [command, setCommand] = useState("");

  const [marketplaceSkill, setMarketplaceSkill] =
    useState<SkillsMarketplaceSkill | null>(null);

  const [url, setUrl] = useState("");
  const [zip, setZip] = useState<File | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const commandValue =
    method === "marketplace"
      ? marketplaceSkill && skillsAddCommand(marketplaceSkill)
      : command.trim();

  const canSubmit =
    method === "upload"
      ? zip !== null
      : Boolean(method === "github" ? url.trim() : commandValue);

  function handleZipChange(event: ChangeEvent<HTMLInputElement>) {
    setZip(event.target.files?.[0] ?? null);
  }

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!canSubmit || busy || !profileId) {
      return;
    }

    setSubmitError(null);
    setRunning(true);

    try {
      if (method === "upload" && zip) {
        await onSubmit({ profileId, zipBase64: await zipToBase64(zip) });
      } else if (method === "github") {
        await onSubmit({ profileId, url: url.trim() });
      } else {
        await onSubmit({ command: commandValue ?? "", profileId });
      }
    } catch (error) {
      setSubmitError(
        error instanceof Error ? error.message : formatError(error)
      );
    } finally {
      setRunning(false);
    }
  }

  return (
    <form className="space-y-6" onSubmit={handleSubmit}>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="tablist">
        {(
          [
            ["marketplace", "skills.sh"],
            ["github", "GitHub URL"],
            ["command", "npx command"],
            ["upload", "Upload ZIP"],
          ] as const
        ).map(([value, label]) => (
          <Button
            disabled={busy}
            key={value}
            onClick={() => setMethod(value)}
            role="tab"
            type="button"
            variant={method === value ? "default" : "outline"}
          >
            {label}
          </Button>
        ))}
      </div>

      {method === "marketplace" ? (
        <SkillsMarketplace
          bashAssigned={bashAssigned}
          busy={busy}
          onSelect={setMarketplaceSkill}
          selected={marketplaceSkill}
        />
      ) : null}

      {method === "github" ? (
        <div className="space-y-2.5">
          <label
            className="block font-medium text-foreground text-sm"
            htmlFor="skill-install-url"
          >
            GitHub URL
          </label>
          <Input
            autoFocus
            disabled={busy}
            id="skill-install-url"
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://github.com/org/repo/tree/main/skills/example"
            value={url}
          />
        </div>
      ) : null}

      {method === "command" ? (
        <div className="space-y-2.5">
          <label
            className="block font-medium text-foreground text-sm"
            htmlFor="skill-install-command"
          >
            npx skills add command
          </label>
          <Input
            autoFocus
            disabled={busy}
            id="skill-install-command"
            onChange={(event) => setCommand(event.target.value)}
            placeholder="npx skills add vercel-labs/agent-skills --skill pdf"
            value={command}
          />
        </div>
      ) : null}

      {method === "upload" ? (
        <div className="space-y-2.5">
          <label
            className="block font-medium text-foreground text-sm"
            htmlFor="skill-install-zip"
          >
            ZIP file
          </label>
          <Input
            accept=".zip,application/zip"
            autoFocus
            disabled={busy}
            id="skill-install-zip"
            onChange={handleZipChange}
            type="file"
          />
        </div>
      ) : null}

      {submitError ? (
        <p
          className="rounded-md bg-destructive/10 px-3 py-2.5 text-destructive text-sm"
          role="alert"
        >
          {submitError}
        </p>
      ) : null}

      <DialogFooter className="gap-3 border-t-0 bg-transparent pt-0 sm:justify-end">
        <Button
          disabled={busy}
          onClick={() => onOpenChange(false)}
          type="button"
          variant="outline"
        >
          Cancel
        </Button>
        <Button disabled={busy || !canSubmit || !profileId} type="submit">
          {busy ? <Spinner className="size-4" /> : "Install skill"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function skillsAddCommand(skill: SkillsMarketplaceSkill) {
  return `npx skills add ${skill.source} --skill ${skill.skillId}`;
}

function SkillsMarketplace({
  bashAssigned,
  busy,
  onSelect,
  selected,
}: {
  bashAssigned: boolean;
  busy: boolean;
  onSelect: (skill: SkillsMarketplaceSkill) => void;
  selected: SkillsMarketplaceSkill | null;
}) {
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 300);

    return () => clearTimeout(timer);
  }, [search]);

  const results = useQuery({
    enabled: query.length >= 2,
    queryFn: () => client.searchSkillsMarketplace(query),
    queryKey: queryKeys.skills.marketplace(query),
    staleTime: 60_000,
  });

  const skills = results.data?.skills;

  return (
    <div className="space-y-3">
      <label
        className="block font-medium text-foreground text-sm"
        htmlFor="skill-marketplace-search"
      >
        Search skills.sh
      </label>
      <Input
        autoFocus
        disabled={busy}
        id="skill-marketplace-search"
        onChange={(event) => setSearch(event.target.value)}
        placeholder="pdf, react, testing"
        value={search}
      />

      <QueryStatus error={results.error} loading={results.isFetching} />

      {skills?.length === 0 ? (
        <p className="text-muted-foreground text-sm">No skills found.</p>
      ) : null}

      {skills?.length ? (
        <ul className="max-h-48 divide-y overflow-y-auto rounded-md border">
          {skills.map((skill) => (
            <li key={skillsAddCommand(skill)}>
              <button
                aria-pressed={
                  selected !== null &&
                  skillsAddCommand(selected) === skillsAddCommand(skill)
                }
                className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-muted aria-pressed:bg-muted"
                disabled={busy}
                onClick={() => onSelect(skill)}
                type="button"
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium">
                    {skill.name}
                  </span>
                  <span className="block truncate text-muted-foreground text-xs">
                    {skill.source}
                  </span>
                </span>
                <span className="shrink-0 text-muted-foreground text-xs">
                  {skill.installs.toLocaleString()} installs
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {selected ? (
        <SkillsMarketplacePreview
          bashAssigned={bashAssigned}
          skill={selected}
        />
      ) : null}
    </div>
  );
}

function QueryStatus({ error, loading }: { error: unknown; loading: boolean }) {
  if (error) {
    return (
      <p className="text-destructive text-sm" role="alert">
        {formatError(error)}
      </p>
    );
  }

  return loading ? <Spinner className="size-4" /> : null;
}

function SkillsMarketplacePreview({
  bashAssigned,
  skill,
}: {
  bashAssigned: boolean;
  skill: SkillsMarketplaceSkill;
}) {
  const command = skillsAddCommand(skill);

  const preview = useQuery({
    queryFn: () => client.previewSkillInstall(command),
    queryKey: queryKeys.skills.marketplacePreview(command),
    staleTime: 60_000,
  });

  if (!preview.data) {
    return <QueryStatus error={preview.error} loading={preview.isFetching} />;
  }

  const { description, estimatedTokens, files } = preview.data;

  return (
    <div className="space-y-2 rounded-md border p-3 text-sm">
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-medium">{preview.data.name}</span>
        <a
          className="text-muted-foreground text-xs underline"
          href={`https://skills.sh/${skill.source}/${skill.skillId}`}
          rel="noreferrer"
          target="_blank"
        >
          skills.sh
        </a>
      </div>
      <p className="line-clamp-3 text-muted-foreground">{description}</p>
      <p className="text-muted-foreground text-xs">
        About {estimatedTokens.toLocaleString()} tokens, {files.length}{" "}
        supporting files
      </p>
      <ul className="max-h-32 overflow-y-auto font-mono text-xs">
        {files.map((file) => (
          <li key={file.path}>
            {file.path}
            {file.executable ? (
              <span className="ml-2 text-amber-600">script</span>
            ) : null}
          </li>
        ))}
      </ul>
      {bashAssigned && files.some((file) => file.executable) ? (
        <p
          className="rounded-md bg-amber-500/10 px-3 py-2 text-amber-700 dark:text-amber-400"
          role="alert"
        >
          This profile has bash, so the agent can run these scripts on the
          server.
        </p>
      ) : null}
    </div>
  );
}
