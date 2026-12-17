import type {
  CodingAgentId,
  CodingAgentUsageResponse,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { cn } from "@nakama/ui/utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LinkSquare02Icon, RefreshIcon } from "hugeicons-react";
import type { ReactNode } from "react";
import { SettingRow, SettingsGroup } from "@/components/CodeModeSettings";
import { CodingAgentLogo } from "@/components/coding-agent-logos";
import { client, formatError } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";

type Account = CodingAgentUsageResponse["accounts"][number];

type Plan = NonNullable<Account["plan"]>;

type Activity = NonNullable<CodingAgentUsageResponse["activity"]>;

type AgentShare = NonNullable<CodingAgentUsageResponse["byAgent"]>[number];

const MANAGE_LINKS: Partial<
  Record<CodingAgentId, { href: string; label: string }>
> = {
  claude: {
    href: "https://claude.ai/settings/usage",
    label: "Manage on claude.ai",
  },
  codex: {
    href: "https://chatgpt.com/codex/settings/usage",
    label: "Manage in ChatGPT",
  },
};

const compactNumber = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 1,
  notation: "compact",
});

// Whole dollars drop ".00", as in "$150".
const usd = new Intl.NumberFormat("en-US", {
  currency: "USD",
  style: "currency",
  trailingZeroDisplay: "stripIfInteger",
});

const credits = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 2,
  minimumFractionDigits: 2,
});

const shortDay = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

function useCodingAgentUsage() {
  return useQuery({
    queryFn: () => client.getCodingAgentUsage(),
    queryKey: queryKeys.codingAgentUsage,
  });
}

/** Header action of the Code mode usage page. */
export function CodeModeUsageRefresh() {
  const queryClient = useQueryClient();
  const { isFetching } = useCodingAgentUsage();

  return (
    <div className="flex items-center">
      <Button
        disabled={isFetching}
        onClick={() =>
          void queryClient.invalidateQueries({
            queryKey: queryKeys.codingAgentUsage,
          })
        }
        size="sm"
        type="button"
        variant="outline"
      >
        <RefreshIcon
          aria-hidden
          className={cn("text-muted-foreground", isFetching && "animate-spin")}
        />
        Refresh
      </Button>
    </div>
  );
}

/** Code mode: coding agent plans, the org's monthly quota and recent use. */
export function CodeModeUsage() {
  const { data, error, isPending, refetch } = useCodingAgentUsage();

  if (isPending) {
    return (
      <div
        aria-busy="true"
        aria-label="Loading usage"
        className="mx-auto h-80 max-w-150 animate-pulse rounded-lg bg-muted/40"
      />
    );
  }

  if (!data) {
    return (
      <div
        className="mx-auto flex max-w-150 items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2"
        role="alert"
      >
        <p className="text-[13px] text-destructive">
          Could not load usage: {formatError(error)}
        </p>
        <Button
          onClick={() => void refetch()}
          size="sm"
          type="button"
          variant="outline"
        >
          Try again
        </Button>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-150 space-y-6 py-1">
      {data.accounts.map((account) => (
        <AccountGroup account={account} key={account.agent} />
      ))}

      <SettingsGroup
        aside={
          <span className="text-muted-foreground text-xs tabular-nums">
            Resets {monthResetLabel(data.month.month)}, 00:00 UTC
          </span>
        }
        title="This month"
      >
        <QuotaMeter
          format={compactNumber.format}
          label="Tokens"
          limit={data.month.tokenLimit}
          used={data.month.tokens}
          warningPercent={data.month.warningPercent}
        />
        {data.monthSpend ? (
          <QuotaMeter
            format={usd.format}
            label="Spend"
            limit={data.monthSpend.limitUsd}
            used={data.monthSpend.usedUsd}
            warningPercent={data.month.warningPercent}
          />
        ) : (
          <NotAvailableRow label="Spend" />
        )}
        {data.month.tokenLimit > 0 ? (
          <p className="flex items-center gap-1.5 bg-muted px-3 py-2 text-muted-foreground text-xs">
            <span aria-hidden className="h-3 w-px bg-foreground/40" />
            Admins get a warning at {data.month.warningPercent}%.
          </p>
        ) : null}
      </SettingsGroup>

      <SettingsGroup title="Last 30 days">
        {data.activity ? (
          <ActivityRows activity={data.activity} />
        ) : (
          <NotAvailableRow label="Sessions, tokens and spend" />
        )}
      </SettingsGroup>

      <SettingsGroup title="By coding agent">
        {data.byAgent ? (
          <AgentShareRows shares={data.byAgent} />
        ) : (
          <NotAvailableRow label="Sessions and tokens" />
        )}
      </SettingsGroup>
    </div>
  );
}

function NotAvailableRow({ label }: { label: string }) {
  return (
    <SettingRow label={label}>
      <span className="text-[13px] text-muted-foreground">Not available</span>
    </SettingRow>
  );
}

function AccountGroup({ account }: { account: Account }) {
  const manage = MANAGE_LINKS[account.agent];
  const { plan } = account;

  return (
    <SettingsGroup
      icon={
        <CodingAgentLogo
          agent={account.agent}
          className="size-3.5 shrink-0 text-primary"
        />
      }
      title={account.label}
    >
      <div className="flex items-center justify-between gap-4 p-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="truncate font-medium text-[13px] text-foreground">
            {plan?.accountEmail ?? "Plan"}
          </p>
          {plan?.planName ? (
            <p className="text-muted-foreground text-xs">{plan.planName}</p>
          ) : null}
          <p className="text-muted-foreground text-xs">
            {plan ? `Updated ${updatedLabel(plan.updatedAt)}` : "Not available"}
          </p>
        </div>
        {manage ? (
          <Button
            nativeButton={false}
            render={
              <a
                aria-label={manage.label}
                href={manage.href}
                rel="noopener noreferrer"
                target="_blank"
              />
            }
            size="sm"
            variant="outline"
          >
            {manage.label}
            <LinkSquare02Icon aria-hidden className="text-muted-foreground" />
          </Button>
        ) : null}
      </div>
      {plan ? <PlanRows plan={plan} /> : null}
    </SettingsGroup>
  );
}

function PlanRows({ plan }: { plan: Plan }) {
  return (
    <>
      {plan.limits.map((limit) => (
        <div
          className="flex items-center justify-between gap-6 p-3"
          key={limit.label}
        >
          <div className="flex min-w-0 flex-col gap-0.5">
            <p className="text-[13px] text-foreground">{limit.label}</p>
            {limit.resetsAt ? (
              <p className="text-muted-foreground text-xs tabular-nums">
                {resetsInLabel(limit.resetsAt, new Date())}
              </p>
            ) : null}
          </div>
          <div className="flex w-60 shrink-0 flex-col items-end gap-1.5">
            <p className="text-[13px] text-muted-foreground">
              <span className="font-medium text-foreground tabular-nums">
                {Math.round(limit.usedPercent)}%
              </span>{" "}
              used
            </p>
            <Bar fillClassName="bg-foreground" percent={limit.usedPercent} />
          </div>
        </div>
      ))}
      {plan.extraUsage === null ? null : (
        <SettingRow label="Extra usage">
          <span className="text-[13px] text-muted-foreground">
            {plan.extraUsage ? "On" : "Off"}
          </span>
        </SettingRow>
      )}
      {plan.credits === null ? null : (
        <SettingRow label="Credits">
          <span className="text-[13px] text-muted-foreground tabular-nums">
            {credits.format(plan.credits)}
          </span>
        </SettingRow>
      )}
    </>
  );
}

/** Decorative: the percent next to it is the text value. */
function Bar({
  children,
  fillClassName,
  percent,
}: {
  children?: ReactNode;
  fillClassName: string;
  percent: number;
}) {
  return (
    <div aria-hidden className="relative h-1.5 w-full rounded-full bg-muted">
      <div
        className={cn("h-full rounded-full", fillClassName)}
        data-slot="meter-fill"
        style={{ width: `${Math.min(100, Math.max(0, percent))}%` }}
      />
      {children}
    </div>
  );
}

function QuotaMeter({
  format,
  label,
  limit,
  used,
  warningPercent,
}: {
  format: (value: number) => string;
  label: string;
  /** 0 means no limit. */
  limit: number;
  used: number;
  warningPercent: number;
}) {
  const percent = limit > 0 ? (used / limit) * 100 : null;

  return (
    <div className="flex flex-col gap-2.5 p-3">
      <div className="flex items-baseline gap-2 text-[13px] tabular-nums">
        <span className="flex-1 text-foreground">{label}</span>
        <span className="font-medium text-foreground">{format(used)}</span>
        <span className="text-muted-foreground">
          {limit > 0 ? `of ${format(limit)}` : "No limit"}
        </span>
        {percent === null ? null : (
          <span className="w-10 text-right text-muted-foreground text-xs">
            {Math.round(percent)}%
          </span>
        )}
      </div>
      {percent === null ? null : (
        <Bar fillClassName="bg-primary" percent={percent}>
          <span
            aria-hidden
            className="absolute -top-0.75 h-3 w-px bg-foreground/40"
            style={{ left: `${warningPercent}%` }}
          />
        </Bar>
      )}
    </div>
  );
}

function ActivityRows({ activity }: { activity: Activity }) {
  const { daily } = activity;

  const peak = daily.reduce<Activity["daily"][number] | null>(
    (best, day) => (!best || day.totalTokens > best.totalTokens ? day : best),
    null
  );

  const peakTokens = peak?.totalTokens ?? 0;

  const change =
    activity.sessionsPrevious7d > 0
      ? Math.round(
          ((activity.sessions7d - activity.sessionsPrevious7d) /
            activity.sessionsPrevious7d) *
            100
        )
      : null;

  const firstDay = daily[0]?.day;

  return (
    <>
      <div className="grid grid-cols-3 divide-x divide-border dark:divide-border/40">
        <Stat
          label="Sessions, 7 days"
          note={
            change === null
              ? null
              : `${change >= 0 ? "+" : ""}${change}% vs previous 7 days`
          }
          value={activity.sessions7d.toLocaleString("en-US")}
        />
        <Stat
          label="Tokens, 30 days"
          note={firstDay ? `Since ${dayLabel(firstDay)}` : null}
          value={compactNumber.format(activity.totalTokens)}
        />
        <Stat
          label="Estimated spend"
          note="At API prices"
          value={usd.format(activity.estimatedCostUsd)}
        />
      </div>
      <div className="flex flex-col gap-2 px-3 pt-3 pb-2.5">
        <div className="flex items-center justify-between">
          <p className="text-[13px] text-foreground">Tokens per day</p>
          {peak && peakTokens > 0 ? (
            <p className="text-muted-foreground text-xs tabular-nums">
              Peak {compactNumber.format(peakTokens)} on {dayLabel(peak.day)}
            </p>
          ) : null}
        </div>
        <div
          aria-label={`Tokens per day for the last ${daily.length} days`}
          className="flex h-20 items-end gap-0.75 border-border border-b dark:border-border/40"
          role="img"
        >
          {daily.map((day, index) => (
            <div
              className={cn(
                "flex-1 rounded-t-xs",
                index === daily.length - 1
                  ? "bg-primary"
                  : "bg-muted-foreground/30"
              )}
              key={day.day}
              style={{
                height: `${peakTokens > 0 ? (day.totalTokens / peakTokens) * 100 : 0}%`,
              }}
              title={`${dayLabel(day.day)}: ${compactNumber.format(day.totalTokens)}`}
            />
          ))}
        </div>
        <div className="flex justify-between text-muted-foreground text-xs tabular-nums">
          <span>{firstDay ? dayLabel(firstDay) : null}</span>
          <span>Today</span>
        </div>
      </div>
    </>
  );
}

function Stat({
  label,
  note,
  value,
}: {
  label: string;
  note: string | null;
  value: string;
}) {
  return (
    <div className="flex flex-col gap-0.5 p-3">
      <p className="text-muted-foreground text-xs">{label}</p>
      <p className="font-semibold text-foreground text-xl tabular-nums tracking-tight">
        {value}
      </p>
      {note ? <p className="text-muted-foreground text-xs">{note}</p> : null}
    </div>
  );
}

function AgentShareRows({ shares }: { shares: AgentShare[] }) {
  const maxTokens = Math.max(0, ...shares.map((share) => share.totalTokens));

  return shares.map((share) => (
    <AgentShareRow key={share.agent} maxTokens={maxTokens} share={share} />
  ));
}

function AgentShareRow({
  maxTokens,
  share,
}: {
  maxTokens: number;
  share: AgentShare;
}) {
  const percent = maxTokens > 0 ? (share.totalTokens / maxTokens) * 100 : 0;

  return (
    <div className="flex h-14 items-center gap-3 px-3">
      <div className="flex w-35 shrink-0 flex-col">
        <p className="truncate font-medium text-[13px] text-foreground">
          {share.label}
        </p>
        <p className="text-muted-foreground text-xs tabular-nums">
          {share.sessions.toLocaleString("en-US")}{" "}
          {share.sessions === 1 ? "session" : "sessions"}
        </p>
      </div>
      <div aria-hidden className="h-1 flex-1 rounded-full bg-muted">
        <div
          className="h-full rounded-full bg-foreground/28"
          style={{ width: `${percent}%` }}
        />
      </div>
      <span className="w-14 shrink-0 text-right text-[13px] text-foreground tabular-nums">
        {compactNumber.format(share.totalTokens)}
      </span>
      <span className="w-16 shrink-0 text-right text-[13px] text-muted-foreground tabular-nums">
        {usd.format(share.estimatedCostUsd)}
      </span>
    </div>
  );
}

/** `YYYY-MM` → the first day of the next month, such as "Jan 1". */
function monthResetLabel(month: string): string {
  const [year, monthIndex] = month.split("-").map(Number);

  return shortDay.format(new Date(Date.UTC(year ?? 1970, monthIndex ?? 0, 1)));
}

function dayLabel(day: string): string {
  return shortDay.format(new Date(`${day}T00:00:00Z`));
}

/** Such as "Resets in 4h 42m (7:00 PM)" or "Resets in 1d (Thu 3:00 PM)". */
function resetsInLabel(resetsAt: string, now: Date): string {
  const at = new Date(resetsAt);

  const minutes = Math.max(
    0,
    Math.round((at.getTime() - now.getTime()) / 60_000)
  );

  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);

  const span =
    days > 0
      ? `${days}d${hours > 0 ? ` ${hours}h` : ""}`
      : hours > 0
        ? `${hours}h${minutes % 60 > 0 ? ` ${minutes % 60}m` : ""}`
        : `${minutes}m`;

  const clock = at.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });

  // Past a day, the reset time also needs its weekday.
  const time =
    days > 0
      ? `${at.toLocaleDateString("en-US", { weekday: "short" })} ${clock}`
      : clock;

  return `Resets in ${span} (${time})`;
}

function updatedLabel(updatedAt: string): string {
  const seconds = (Date.now() - new Date(updatedAt).getTime()) / 1000;

  if (seconds < 60) {
    return "just now";
  }

  return new Date(updatedAt).toLocaleString("en-US", {
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    month: "short",
  });
}
