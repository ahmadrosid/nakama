import { Switch } from "@nakama/ui/switch";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  SecurityCheckIcon,
  UnavailableIcon,
} from "hugeicons-react";
import { type ReactNode, useState } from "react";
import { Link } from "react-router-dom";
import { CodeModeBackground } from "@/components/CodeModeBackground";
import { ProviderSettingsCard } from "@/components/settings/ProviderSettingsCard";
import { ThemeToggle } from "@/components/ThemeToggle";
import { client } from "@/lib/client";
import {
  CODE_BACKGROUNDS,
  type CodeBackgroundId,
  useCodeBackground,
} from "@/lib/code-mode";
import { PAGE_PATHS } from "@/lib/navigation";
import { queryKeys } from "@/lib/query-keys";

// Borderless, like the pickers in the Code mode composer.
const PICKER_CLASS =
  "flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] text-foreground disabled:opacity-50";

export function SettingsGroup({
  aside,
  children,
  icon,
  title,
}: {
  /** Shown at the end of the heading row. */
  aside?: ReactNode;
  children: ReactNode;
  /** With an icon, the title names a thing, so it is not muted. */
  icon?: ReactNode;
  title: string;
}) {
  const headingId = `code-settings-${title.toLowerCase().replace(/\s+/g, "-")}`;

  return (
    <section aria-labelledby={headingId} className="space-y-2">
      <div className="flex items-center justify-between gap-4">
        <h2
          className={`flex items-center gap-2 font-medium text-[13px] ${icon ? "text-foreground" : "text-muted-foreground"}`}
          id={headingId}
        >
          {icon}
          {title}
        </h2>
        {aside}
      </div>
      <div className="divide-y divide-border rounded-lg border border-border dark:divide-border/40 dark:border-border/40 dark:bg-sidebar">
        {children}
      </div>
    </section>
  );
}

export function SettingRow({
  children,
  label,
}: {
  children: ReactNode;
  label: string;
}) {
  return (
    <div className="flex h-11 items-center justify-between gap-4 px-3">
      <p className="min-w-0 truncate text-[13px] text-foreground">{label}</p>
      <div className="flex shrink-0 items-center">{children}</div>
    </div>
  );
}

function StatusDot({ ok }: { ok: boolean }) {
  return (
    <span
      aria-hidden
      className={`size-2 shrink-0 rounded-full ${ok ? "bg-emerald-500" : "bg-destructive"}`}
    />
  );
}

function GithubCliStatus() {
  const { data, isError, isPending } = useQuery({
    queryFn: () => client.getGithubAccount(),
    queryKey: queryKeys.githubAccount,
  });

  if (isPending) {
    return (
      <span className="px-2 text-[13px] text-muted-foreground">Checking…</span>
    );
  }

  if (isError) {
    return (
      <span className="px-2 text-[13px] text-destructive" role="status">
        Could not check
      </span>
    );
  }

  const text =
    data.status === "ready"
      ? data.login
      : data.status === "signed-out"
        ? "Not signed in"
        : "Not installed";

  return (
    <span className="flex items-center gap-1.5 px-2 text-[13px] text-foreground">
      <StatusDot ok={data.status === "ready"} />
      {text}
    </span>
  );
}

function BackgroundOption({
  checked,
  children,
  id,
  label,
  onPick,
}: {
  checked: boolean;
  children: ReactNode;
  id: CodeBackgroundId;
  label: string;
  onPick: (id: CodeBackgroundId) => void;
}) {
  return (
    <label className="flex min-w-0 cursor-pointer flex-col gap-1.5">
      <input
        checked={checked}
        className="peer sr-only"
        name="code-background"
        onChange={() => onPick(id)}
        type="radio"
        value={id}
      />
      <span
        className={`flex h-20 w-full items-center justify-center overflow-hidden rounded-md border bg-background peer-focus-visible:ring-2 peer-focus-visible:ring-ring ${checked ? "border-foreground ring-1 ring-foreground" : "border-border hover:border-muted-foreground"}`}
      >
        {children}
      </span>
      <span
        className={`text-xs ${checked ? "font-medium text-foreground" : "text-muted-foreground"}`}
      >
        {label}
      </span>
    </label>
  );
}

function BackgroundSettings() {
  const { id, opacity, setBackground, setOpacity } = useCodeBackground();

  return (
    <SettingsGroup title="Background">
      <fieldset className="grid grid-cols-4 gap-2.5 p-3">
        <legend className="sr-only">Background</legend>
        <BackgroundOption
          checked={id === "none"}
          id="none"
          label="None"
          onPick={setBackground}
        >
          <UnavailableIcon
            aria-hidden
            className="size-6 text-muted-foreground"
          />
        </BackgroundOption>
        {CODE_BACKGROUNDS.map((background) => (
          <BackgroundOption
            checked={id === background.id}
            id={background.id}
            key={background.id}
            label={background.label}
            onPick={setBackground}
          >
            <span className="relative size-full bg-neutral-950">
              <CodeModeBackground
                animate={false}
                pixel={1}
                scene={background.id}
              />
            </span>
          </BackgroundOption>
        ))}
      </fieldset>
      <SettingRow label="Opacity">
        <div className="flex items-center gap-3">
          <input
            aria-label="Opacity"
            className="w-40 accent-foreground disabled:opacity-50"
            disabled={id === "none"}
            max={100}
            min={0}
            onChange={(event) => setOpacity(Number(event.target.value))}
            type="range"
            value={opacity}
          />
          <span className="w-9 text-right text-[13px] text-muted-foreground tabular-nums">
            {opacity}%
          </span>
        </div>
      </SettingRow>
    </SettingsGroup>
  );
}

/**
 * Code mode settings. Sessions are not built yet, so the rows that only they
 * would read stay disabled, like the sidebar's New session.
 */
export function CodeModeSettings() {
  const [formError, setFormError] = useState<string | null>(null);
  const [addProviderOpen, setAddProviderOpen] = useState(false);

  return (
    <div className="mx-auto max-w-150 space-y-6 py-1">
      <ProviderSettingsCard
        addOpen={addProviderOpen}
        compact
        formError={formError}
        onAddOpenChange={setAddProviderOpen}
        onFormError={setFormError}
      />

      <SettingsGroup title="Sessions">
        <SettingRow label="Default model">
          <button className={PICKER_CLASS} disabled type="button">
            Model
            <ArrowDown01Icon
              aria-hidden
              className="size-3 text-muted-foreground"
            />
          </button>
        </SettingRow>
        <SettingRow label="Permission">
          <button className={PICKER_CLASS} disabled type="button">
            <SecurityCheckIcon
              aria-hidden
              className="size-3.5"
              strokeWidth={1.75}
            />
            Ask for approval
            <ArrowDown01Icon
              aria-hidden
              className="size-3 text-muted-foreground"
            />
          </button>
        </SettingRow>
        <SettingRow label="Allowed commands">
          <button
            className="flex items-center gap-1 px-2 text-[13px] text-muted-foreground disabled:opacity-50"
            disabled
            type="button"
          >
            None
            <ArrowRight01Icon aria-hidden className="size-3.5" />
          </button>
        </SettingRow>
        <SettingRow label="Worktree for each session">
          <Switch
            aria-label="Worktree for each session"
            checked
            disabled
            onCheckedChange={() => undefined}
          />
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup title="General">
        <SettingRow label="Coding agent usage">
          <Link
            className="flex items-center gap-1 px-2 text-[13px] text-muted-foreground hover:text-foreground"
            to={PAGE_PATHS.usage}
          >
            View
            <ArrowRight01Icon aria-hidden className="size-3.5" />
          </Link>
        </SettingRow>
        <SettingRow label="GitHub CLI">
          <GithubCliStatus />
        </SettingRow>
        <SettingRow label="Theme">
          <ThemeToggle compact />
        </SettingRow>
      </SettingsGroup>

      <BackgroundSettings />
    </div>
  );
}
