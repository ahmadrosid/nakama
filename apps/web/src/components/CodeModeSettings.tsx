import { Card, CardContent } from "@nakama/ui/card";
import { Input } from "@nakama/ui/input";
import { Switch } from "@nakama/ui/switch";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  SecurityCheckIcon,
} from "hugeicons-react";
import { type ReactNode, useState } from "react";
import { ProviderSettingsCard } from "@/components/settings/ProviderSettingsCard";
import { ThemeToggle } from "@/components/ThemeToggle";
import { client } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";

// Same look as the disabled pickers in the Code mode composer.
const PICKER_CLASS =
  "flex h-7 items-center gap-1.5 rounded-lg border border-border px-2.5 text-[13px] text-foreground disabled:opacity-50";

function SettingsGroup({
  children,
  title,
}: {
  children: ReactNode;
  title: string;
}) {
  const headingId = `code-settings-${title.toLowerCase()}`;

  return (
    <section aria-labelledby={headingId} className="space-y-2">
      <h2 className="font-medium text-foreground text-sm" id={headingId}>
        {title}
      </h2>
      <Card className="w-full border-border shadow-none dark:border-border/40 dark:bg-sidebar">
        <CardContent className="divide-y divide-border p-0 dark:divide-border/40">
          {children}
        </CardContent>
      </Card>
    </section>
  );
}

function SettingRow({
  children,
  description,
  label,
}: {
  children: ReactNode;
  description?: string;
  label: string;
}) {
  return (
    <div className="flex items-center gap-4 px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="font-medium text-[13px] text-foreground">{label}</p>
        {description ? (
          <p className="text-muted-foreground text-xs">{description}</p>
        ) : null}
      </div>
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
    return <span className="text-[13px] text-muted-foreground">Checking…</span>;
  }

  if (isError) {
    return (
      <span className="text-[13px] text-destructive" role="status">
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
    <span className="flex items-center gap-1.5 text-[13px] text-foreground">
      <StatusDot ok={data.status === "ready"} />
      {text}
    </span>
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
    <div className="mx-auto max-w-160 space-y-7 py-1">
      <ProviderSettingsCard
        addOpen={addProviderOpen}
        compact
        formError={formError}
        onAddOpenChange={setAddProviderOpen}
        onFormError={setFormError}
      />

      <SettingsGroup title="Permissions">
        <SettingRow
          description="Used by new sessions."
          label="Default permission"
        >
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
        <SettingRow
          description="These never need approval."
          label="Allowed commands"
        >
          <button
            className="flex items-center gap-1 text-[13px] text-muted-foreground disabled:opacity-50"
            disabled
            type="button"
          >
            No commands
            <ArrowRight01Icon aria-hidden className="size-3.5" />
          </button>
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup title="GitHub">
        <SettingRow
          description="Used to read and create pull requests."
          label="GitHub CLI"
        >
          <GithubCliStatus />
        </SettingRow>
        <SettingRow
          description="Added to every new branch."
          label="Branch prefix"
        >
          <Input
            aria-label="Branch prefix"
            className="h-7 w-40 font-mono text-xs"
            disabled
            placeholder="nakama/"
          />
        </SettingRow>
        <SettingRow
          description="Keeps sessions in separate folders."
          label="Worktree for each session"
        >
          <Switch
            aria-label="Worktree for each session"
            checked
            disabled
            onCheckedChange={() => undefined}
          />
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup title="Model">
        <SettingRow description="Used by new sessions." label="Default model">
          <button className={PICKER_CLASS} disabled type="button">
            Model
            <ArrowDown01Icon
              aria-hidden
              className="size-3 text-muted-foreground"
            />
          </button>
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup title="Appearance">
        <SettingRow label="Theme">
          <ThemeToggle compact />
        </SettingRow>
      </SettingsGroup>
    </div>
  );
}
