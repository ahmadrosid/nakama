import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import type {
  AutomationDelivery,
  AutomationRunRecord,
  AutomationRunStatus,
  AutomationToolLimit,
  AutomationTrigger,
  ProfileSummary,
  StoredAutomation,
} from "@nakama/core/contract";
import { MAX_SESSION_SEARCH_LENGTH } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { Checkbox } from "@nakama/ui/checkbox";
import { Command, CommandItem, CommandList } from "@nakama/ui/command";
import { DialogOverlay, DialogTitle } from "@nakama/ui/dialog";
import { Input } from "@nakama/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTrigger,
} from "@nakama/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@nakama/ui/select";
import { Spinner } from "@nakama/ui/spinner";
import { Switch } from "@nakama/ui/switch";
import { Textarea } from "@nakama/ui/textarea";
import { cn } from "@nakama/ui/utils";
import {
  Alert02Icon,
  ArrowDown01Icon,
  ArrowRight01Icon,
  Cancel01Icon,
  CancelCircleIcon,
  CheckmarkCircle01Icon,
  Copy01Icon,
  Delete02Icon,
  FilterMailIcon,
  GitCommitIcon,
  GitPullRequestIcon,
  Globe02Icon,
  Loading03Icon,
  Notification01Icon,
  RefreshIcon,
  Search01Icon,
  TestTube01Icon,
  UserGroupIcon,
} from "hugeicons-react";
import { type ReactNode, useContext, useMemo, useState } from "react";
import { ChatMessageList } from "@/components/chat/chat-message-list";
import { ProfileAvatar } from "@/components/ProfileAvatar";
import { SaveRegressionCaseDialog } from "@/components/regression-cases";
import { TimezoneSelect } from "@/components/TimezoneSelect";
import { AuthContext } from "@/context/auth-context-shared";
import { ChatAttachmentPanelProvider } from "@/context/chat-attachment-panel-context";
import { useChatAttachmentPanel } from "@/context/use-chat-attachment-panel";
import { useAutomationRunTranscriptQuery } from "@/hooks/use-automations";
import { useUserTimezone } from "@/hooks/use-timezones";
import {
  formatFutureRelativeTime,
  formatSessionRelativeTime,
  formatSessionTimestamp,
} from "@/lib/chat-history";
import { formatError } from "@/lib/client";
import { useAppMode } from "@/lib/code-mode";
import { canAccessIntegrationsPage } from "@/lib/navigation";
import {
  automationRunMessages,
  formatRunDuration,
  HOURLY_INTERVALS,
  previewAutomationSchedule,
  readSchedulePreset,
  runPreviewText,
  schedulePresetTrigger,
  summarizeAutomationListMeta,
} from "@/pages/automations/automations-page.shared";

export function AutomationListItem({
  automation,
  selected,
  unreadCount,
  busy,
  running,
  onSelect,
  onDelete,
}: {
  automation: StoredAutomation;
  selected: boolean;
  unreadCount: number;
  busy: boolean;
  running: boolean;
  onSelect: () => void;
  /** Without it the row has no delete button. */
  onDelete?: (automation: StoredAutomation) => void;
}) {
  return (
    <div
      className={cn(
        "group flex w-full items-start gap-2 transition-colors",
        selected
          ? "bg-muted dark:bg-muted/50"
          : "focus-within:bg-muted/25 hover:bg-muted/25"
      )}
    >
      <button
        aria-current={selected ? "true" : undefined}
        className="flex min-w-0 flex-1 items-start gap-3 px-3 py-3 text-left focus-visible:outline-none"
        onClick={onSelect}
        type="button"
      >
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center gap-2">
            {unreadCount > 0 ? (
              <span
                aria-label={`${unreadCount} unread run${unreadCount === 1 ? "" : "s"}`}
                className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-primary px-1 font-medium text-[10px] text-primary-foreground tabular-nums leading-none"
              >
                {unreadCount > 99 ? "99+" : unreadCount}
              </span>
            ) : null}
            <p className="truncate font-medium text-foreground text-sm">
              {automation.name}
            </p>
          </div>
          <p className="truncate text-muted-foreground text-xs">
            {summarizeAutomationListMeta(automation)}
          </p>
          <div className="flex items-center gap-2">
            {running ? (
              <Spinner aria-hidden className="size-3 text-primary" />
            ) : (
              <AutomationStateDot enabled={automation.enabled} />
            )}
            <p className="text-2xs text-muted-foreground">
              {running
                ? "Running"
                : automation.nextRunAt
                  ? `Next ${formatFutureRelativeTime(automation.nextRunAt)}`
                  : automation.lastRunAt
                    ? `Last ${formatSessionRelativeTime(automation.lastRunAt)}`
                    : "No runs yet"}
            </p>
          </div>
        </div>
      </button>

      {onDelete ? (
        <Button
          aria-label={`Delete ${automation.name}`}
          className="mt-2 mr-2 shrink-0 text-destructive opacity-0 hover:text-destructive focus-visible:opacity-100 group-hover:opacity-100"
          disabled={busy}
          onClick={() => onDelete(automation)}
          size="icon-sm"
          type="button"
          variant="ghost"
        >
          <Delete02Icon aria-hidden className="size-3.5" />
        </Button>
      ) : null}
    </div>
  );
}

export function AutomationListSkeleton() {
  return (
    <div
      aria-busy="true"
      aria-label="Loading automations"
      className="min-h-[12rem] space-y-2 px-2 pb-2"
    >
      {Array.from({ length: 5 }).map((_, index) => (
        <div
          className="flex items-start gap-3 rounded-md px-3 py-3"
          key={index}
        >
          <div className="mt-0.5 size-4 shrink-0 animate-pulse rounded bg-muted/50" />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="h-4 w-2/3 animate-pulse rounded bg-muted/50" />
            <div className="h-3 w-1/2 animate-pulse rounded bg-muted/40" />
            <div className="h-3 w-14 animate-pulse rounded bg-muted/35" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function AutomationSearch({
  value,
  disabled,
  onChange,
  onClear,
}: {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
  onClear: () => void;
}) {
  return (
    <div className="relative">
      {value ? (
        <button
          aria-label="Clear search"
          className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground"
          onClick={onClear}
          type="button"
        >
          <Cancel01Icon aria-hidden className="size-4" />
        </button>
      ) : (
        <Search01Icon
          aria-hidden
          className="pointer-events-none absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
        />
      )}
      <Input
        aria-label="Search automations"
        className="border-border/60 bg-white pr-8 pl-2 shadow-none focus-visible:border-border/60 focus-visible:ring-0"
        disabled={disabled}
        maxLength={MAX_SESSION_SEARCH_LENGTH}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            onClear();
          }
        }}
        placeholder="Search automations"
        value={value}
      />
    </div>
  );
}

const TIME_OPTIONS = Array.from({ length: 96 }, (_, index) => {
  const hour = Math.floor(index / 4);
  const minute = String((index % 4) * 15).padStart(2, "0");

  return {
    label: `${hour % 12 || 12}:${minute}${hour < 12 ? "am" : "pm"}`,
    value: `${String(hour).padStart(2, "0")}:${minute}`,
  };
});

function hoursLabel(hours: string) {
  return hours === "1" ? "1 hour" : `${hours} hours`;
}

const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

/** What the chosen agent has, by the ids a tool limit stores. */
export type AutomationToolOptions = {
  [Key in keyof AutomationToolLimit]: Array<{ id: string; label: string }>;
};

export function AutomationEditorForm({
  automation,
  busy,
  onChange,
  profiles,
  savedTrigger,
  toolOptions,
}: {
  automation: StoredAutomation;
  busy: boolean;
  onChange: (patch: Partial<StoredAutomation>) => void;
  profiles: ProfileSummary[];
  savedTrigger?: AutomationTrigger;
  toolOptions?: AutomationToolOptions;
}) {
  const scheduleTrigger =
    automation.trigger.type === "schedule" ? automation.trigger : null;

  return (
    <div className="grid gap-6">
      <Field label="Name">
        <Input
          aria-label="Name"
          className="h-auto rounded-none border-transparent px-0 py-1 font-semibold text-xl shadow-none md:text-xl"
          disabled={busy}
          onChange={(event) => onChange({ name: event.target.value })}
          value={automation.name}
        />
      </Field>
      <Field label="Assistant">
        <Select
          disabled={busy}
          onValueChange={(value) => {
            const profileId = String(value);

            if (profileId) {
              onChange({ profileId });
            }
          }}
          value={automation.profileId}
        >
          <SelectTrigger className="w-full">
            <SelectValue placeholder="Select profile">
              {
                profiles.find((profile) => profile.id === automation.profileId)
                  ?.name
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {profiles.map((profile) => (
              <SelectItem key={profile.id} value={profile.id}>
                <span className="flex items-center gap-2">
                  <ProfileAvatar profile={profile} size="sm" />
                  <span>{profile.name}</span>
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field label="What should it do?">
        <Textarea
          aria-label="What should it do?"
          className="min-h-24 resize-y rounded-xl p-3 text-sm leading-relaxed"
          disabled={busy}
          onChange={(event) => onChange({ prompt: event.target.value })}
          value={automation.prompt}
        />
      </Field>
      <AutomationScheduleFields
        automation={automation}
        busy={busy}
        onChange={onChange}
        savedTrigger={savedTrigger}
      />
      <DeliverySettingsFields
        busy={busy}
        delivery={automation.delivery}
        onChange={(delivery) => onChange({ delivery })}
      />
      {toolOptions ? (
        <ToolLimitFields
          busy={busy}
          limit={automation.toolLimit}
          onChange={(toolLimit) => onChange({ toolLimit })}
          options={toolOptions}
        />
      ) : null}
      <details className="group border-border border-t pt-3">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 font-semibold sm:min-h-10 [&::-webkit-details-marker]:hidden">
          More options
          <ArrowDown01Icon
            aria-hidden
            className="size-4 text-muted-foreground transition-transform group-open:rotate-180"
          />
        </summary>
        <div className="grid gap-4 pt-3">
          <Field label="Notes">
            <Input
              disabled={busy}
              onChange={(event) =>
                onChange({ description: event.target.value })
              }
              value={automation.description}
            />
          </Field>

          {scheduleTrigger ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Advanced schedule">
                <Input
                  disabled={busy}
                  onChange={(event) =>
                    onChange({
                      trigger: {
                        cron: event.target.value,
                        timezone: scheduleTrigger.timezone,
                        type: "schedule",
                      },
                    })
                  }
                  value={scheduleTrigger.cron}
                />
              </Field>
              <Field label="Timezone">
                <TimezoneSelect
                  allowAccountDefault
                  disabled={busy}
                  onValueChange={(timezone) =>
                    onChange({
                      trigger: {
                        cron: scheduleTrigger.cron,
                        timezone,
                        type: "schedule",
                      },
                    })
                  }
                  value={scheduleTrigger.timezone}
                />
              </Field>
            </div>
          ) : null}
          <div>
            {automation.delivery ? (
              <Field label="Notify on">
                <Select
                  disabled={busy}
                  onValueChange={(value) => {
                    const notifyValues: NonNullable<
                      AutomationDelivery["notifyOn"]
                    >[] = ["success", "failure", "both"];

                    const notifyOn = notifyValues.find(
                      (notifyValue) => notifyValue === String(value)
                    );

                    if (notifyOn && automation.delivery) {
                      onChange({
                        delivery: { ...automation.delivery, notifyOn },
                      });
                    }
                  }}
                  value={automation.delivery.notifyOn ?? "success"}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="success">Successful runs</SelectItem>
                    <SelectItem value="failure">Failed runs</SelectItem>
                    <SelectItem value="both">Success and failure</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
            ) : null}
          </div>
        </div>
      </details>
    </div>
  );
}

function AutomationScheduleFields({
  automation,
  busy,
  onChange,
  savedTrigger,
}: {
  automation: StoredAutomation;
  busy: boolean;
  onChange: (patch: Partial<StoredAutomation>) => void;
  savedTrigger?: AutomationTrigger;
}) {
  const scheduleTrigger =
    automation.trigger.type === "schedule" ? automation.trigger : null;

  const preset = readSchedulePreset(automation.trigger);

  const frequency =
    automation.trigger.type === "manual" ||
    automation.trigger.type === "webhook"
      ? automation.trigger.type
      : (preset?.frequency ?? "custom");

  return (
    <>
      <fieldset className="min-w-0 space-y-2">
        <legend className="mb-2 font-semibold text-sm">How often?</legend>
        <div className="flex flex-wrap gap-2">
          {(
            [
              ["manual", "Only when I ask"],
              ["hourly", "Hourly"],
              ["daily", "Every day"],
              ["weekdays", "Weekdays"],
              ["weekly", "Weekly"],
              ["monthly", "Monthly"],
              ["webhook", "On webhook"],
            ] as const
          ).map(([value, label]) => (
            <Button
              aria-pressed={frequency === value}
              className="h-auto min-h-9 rounded-full px-3 py-1 aria-pressed:border-primary aria-pressed:bg-primary/5 aria-pressed:text-foreground aria-pressed:ring-1 aria-pressed:ring-primary sm:min-h-8"
              disabled={busy}
              key={value}
              onClick={() =>
                onChange({
                  trigger: schedulePresetTrigger(value, automation.trigger),
                })
              }
              type="button"
              variant="outline"
            >
              {label}
            </Button>
          ))}
        </div>
        {preset?.frequency === "weekly" && scheduleTrigger ? (
          <Field label="On">
            <Select
              disabled={busy}
              onValueChange={(value) =>
                onChange({
                  trigger: {
                    ...scheduleTrigger,
                    cron: `${preset.minute} ${preset.hour} * * ${value}`,
                  },
                })
              }
              value={preset.weekday}
            >
              <SelectTrigger className="w-full">
                <SelectValue>{WEEKDAYS[Number(preset.weekday)]}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {WEEKDAYS.map((day, index) => (
                  <SelectItem key={day} value={String(index)}>
                    {day}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        ) : null}
        {preset?.frequency === "hourly" && scheduleTrigger ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Every">
              <Select
                disabled={busy}
                onValueChange={(value) =>
                  onChange({
                    trigger: {
                      ...scheduleTrigger,
                      cron: `${preset.minute} ${value === "1" ? "*" : `*/${value}`} * * *`,
                    },
                  })
                }
                value={preset.everyHours}
              >
                <SelectTrigger className="w-full">
                  <SelectValue>{hoursLabel(preset.everyHours)}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {HOURLY_INTERVALS.map((hours) => (
                    <SelectItem key={hours} value={hours}>
                      {hoursLabel(hours)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="At minute">
              <Select
                disabled={busy}
                onValueChange={(value) =>
                  onChange({
                    trigger: {
                      ...scheduleTrigger,
                      cron: `${value} ${preset.hour} * * *`,
                    },
                  })
                }
                value={preset.minute}
              >
                <SelectTrigger className="w-full">
                  <SelectValue>:{preset.minute.padStart(2, "0")}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {Array.from({ length: 60 }, (_, index) => (
                    <SelectItem key={index} value={String(index)}>
                      :{String(index).padStart(2, "0")}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>
        ) : null}
        {preset?.frequency === "monthly" && scheduleTrigger ? (
          <Field label="Day of the month">
            <Select
              disabled={busy}
              onValueChange={(value) =>
                onChange({
                  trigger: {
                    ...scheduleTrigger,
                    cron: `${preset.minute} ${preset.hour} ${value} * *`,
                  },
                })
              }
              value={preset.day}
            >
              <SelectTrigger className="w-full">
                <SelectValue>{preset.day}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {Array.from({ length: 31 }, (_, index) => (
                  <SelectItem key={index + 1} value={String(index + 1)}>
                    {index + 1}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        ) : null}
        {savedTrigger?.type === "webhook" &&
        automation.trigger.type !== "webhook" ? (
          <p
            className="text-pretty text-amber-700 text-xs dark:text-amber-400"
            role="alert"
          >
            Saving deletes the webhook secret. Webhook calls stop working.
          </p>
        ) : null}
        {frequency === "custom" ? (
          <p className="text-muted-foreground text-sm">
            {automation.trigger.type === "runAt"
              ? `Once, ${automation.trigger.at}`
              : `Custom schedule: ${scheduleTrigger?.cron}`}
          </p>
        ) : null}
      </fieldset>
      <AutomationTimeFields
        automation={automation}
        busy={busy}
        onChange={onChange}
      />
      <AutomationNextRun automation={automation} />
    </>
  );
}

function AutomationNextRun({ automation }: { automation: StoredAutomation }) {
  const { data: userTimezone, isError } = useUserTimezone();

  if (
    automation.trigger.type === "manual" ||
    automation.trigger.type === "webhook"
  ) {
    return null;
  }

  const timezone = automation.trigger.timezone ?? userTimezone;
  let label = "Turned off";

  if (automation.enabled) {
    label = isError ? "Time zone unavailable" : "Loading time zone…";

    if (timezone) {
      label =
        previewAutomationSchedule(automation.trigger, timezone) ??
        "No upcoming run";
    }
  }

  return (
    <p
      aria-live="polite"
      className="rounded-lg bg-muted/40 px-3 py-2 text-muted-foreground text-sm"
    >
      Next run: <span className="font-semibold text-foreground">{label}</span>
    </p>
  );
}

function AutomationTimeFields({
  automation,
  busy,
  onChange,
}: {
  automation: StoredAutomation;
  busy: boolean;
  onChange: (patch: Partial<StoredAutomation>) => void;
}) {
  const preset = readSchedulePreset(automation.trigger);

  const scheduleTrigger =
    automation.trigger.type === "schedule" ? automation.trigger : null;

  const [pickingTime, setPickingTime] = useState(false);

  const timeValue = preset
    ? `${preset.hour.padStart(2, "0")}:${preset.minute.padStart(2, "0")}`
    : "";

  const customTime = preset && !["07:00", "12:00", "18:00"].includes(timeValue);

  function changeTime(value: string) {
    if (!(value && preset && scheduleTrigger)) {
      return;
    }

    const [hour, minute] = value.split(":");

    onChange({
      trigger: {
        ...scheduleTrigger,
        cron: `${Number(minute)} ${Number(hour)} ${preset.day} * ${preset.weekday}`,
      },
    });
  }

  return (
    <>
      {preset && preset.frequency !== "hourly" ? (
        <fieldset className="min-w-0">
          <legend className="mb-2 font-semibold text-sm">What time?</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(
              [
                ["07:00", "Morning", "7:00 AM"],
                ["12:00", "Midday", "12:00 PM"],
                ["18:00", "Evening", "6:00 PM"],
              ] as const
            ).map(([value, label, time]) => (
              <Button
                aria-label={label}
                aria-pressed={!customTime && timeValue === value}
                className="h-auto min-h-11 flex-col items-start gap-0 rounded-lg px-3 py-1.5 text-left aria-pressed:border-primary aria-pressed:bg-primary/5 aria-pressed:text-foreground aria-pressed:ring-1 aria-pressed:ring-primary"
                disabled={busy}
                key={value}
                onClick={() => {
                  setPickingTime(false);
                  changeTime(value);
                }}
                type="button"
                variant="outline"
              >
                <span>{label}</span>
                <span className="font-normal text-muted-foreground text-xs">
                  {time}
                </span>
              </Button>
            ))}
            <Popover onOpenChange={setPickingTime} open={pickingTime}>
              <PopoverTrigger
                render={
                  <Button
                    aria-label="Pick a time"
                    aria-pressed={Boolean(customTime)}
                    className="h-auto min-h-11 flex-col items-start gap-0 rounded-lg border-dashed px-3 py-1.5 text-left aria-pressed:border-primary aria-pressed:bg-primary/5 aria-pressed:ring-1 aria-pressed:ring-primary"
                    disabled={busy}
                    type="button"
                    variant="outline"
                  />
                }
              >
                <span>Pick a time</span>
                <span className="font-normal text-muted-foreground text-xs">
                  {customTime ? timeValue : "Any time of day"}
                </span>
              </PopoverTrigger>
              <PopoverContent align="end" className="min-w-48 rounded-2xl p-4">
                <PopoverHeader title="Pick a time" />
                <Input
                  aria-label="Run time"
                  className="h-11 rounded-xl tabular-nums"
                  disabled={busy}
                  onChange={(event) => changeTime(event.target.value)}
                  type="time"
                  value={timeValue}
                />
                <Command
                  aria-label="Time options"
                  className="mt-3 h-auto rounded-none! p-0"
                  defaultValue={timeValue}
                  shouldFilter={false}
                  tabIndex={0}
                >
                  <CommandList aria-label="Time options" className="max-h-60">
                    {TIME_OPTIONS.map((option) => (
                      <CommandItem
                        className="min-h-10 rounded-none px-3 tabular-nums"
                        data-checked={option.value === timeValue}
                        disabled={busy}
                        key={option.value}
                        onSelect={() => {
                          changeTime(option.value);
                          setPickingTime(false);
                        }}
                        value={option.value}
                      >
                        {option.label}
                      </CommandItem>
                    ))}
                  </CommandList>
                </Command>
              </PopoverContent>
            </Popover>
          </div>
        </fieldset>
      ) : null}
    </>
  );
}

export function AutomationPanelPlaceholder({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-4 py-12 text-center">
      {children}
    </div>
  );
}

export function AutomationDetailSkeleton() {
  return (
    <div
      aria-busy="true"
      aria-label="Loading automation"
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="mb-5 flex shrink-0 flex-col gap-4 sm:flex-row sm:justify-between">
        <div className="flex-1 space-y-2">
          <div className="h-5 w-48 animate-pulse rounded bg-muted/50" />
          <div className="h-10 animate-pulse rounded bg-muted/40" />
          <div className="h-3 w-64 animate-pulse rounded bg-muted/35" />
        </div>
        <div className="hidden h-9 gap-2 lg:flex">
          {Array.from({ length: 4 }).map((_, index) => (
            <div
              className="h-7 w-20 animate-pulse rounded-md bg-muted/40"
              key={index}
            />
          ))}
        </div>
      </div>
      <div className="mb-5 h-9 animate-pulse rounded-md bg-muted/30 lg:hidden" />
      <div className="flex min-h-0 flex-1 flex-col border-border border-t pt-5">
        <div className="mb-4 h-10 shrink-0">
          <div className="h-4 w-28 animate-pulse rounded bg-muted/50" />
          <div className="mt-2 h-3 w-20 animate-pulse rounded bg-muted/35" />
        </div>
        <ListSkeleton rows={3} />
      </div>
    </div>
  );
}

type AutomationIdea = {
  icon: typeof Alert02Icon;
  task: string;
  when: string;
};

const AGENT_AUTOMATION_IDEAS: AutomationIdea[] = [
  {
    icon: Notification01Icon,
    task: "Read my email and calendar. Tell me what is important today.",
    when: "Every weekday at 8:30",
  },
  {
    icon: FilterMailIcon,
    task: "Check my new email. Show me only the emails I need to answer.",
    when: "Every hour",
  },
  {
    icon: UserGroupIcon,
    task: "Write a short report of what my team did this week.",
    when: "Every Friday at 16:00",
  },
  {
    icon: Globe02Icon,
    task: "Search the web for news about our competitors. Tell me what changed.",
    when: "Every Monday at 9:00",
  },
];

const CODE_AUTOMATION_IDEAS: AutomationIdea[] = [
  {
    icon: GitPullRequestIcon,
    task: "Review the open pull requests. Tell me which ones need my review.",
    when: "Every weekday at 8:30",
  },
  {
    icon: Alert02Icon,
    task: "Check the CI runs on main. Tell me when a build fails.",
    when: "Every hour",
  },
  {
    icon: GitCommitIcon,
    task: "Write a short report of what the team merged this week.",
    when: "Every Friday at 16:00",
  },
  {
    icon: RefreshIcon,
    task: "Find outdated dependencies. Open a pull request that updates them.",
    when: "Every Monday at 9:00",
  },
];

export function AutomationExample({
  onUse,
}: {
  onUse: (draft: string) => void;
}) {
  const [text, setText] = useState("");
  const { mode } = useAppMode();
  const task = text.trim();
  const codeMode = mode === "code";
  const ideas = codeMode ? CODE_AUTOMATION_IDEAS : AGENT_AUTOMATION_IDEAS;

  return (
    <form
      className="flex w-full max-w-xl flex-col gap-4 text-left"
      onSubmit={(event) => {
        event.preventDefault();

        if (task) {
          onUse(`Create an automation. ${task}`);
        }
      }}
    >
      <label
        className="text-center font-semibold text-foreground text-xl tracking-tight"
        htmlFor="automation-idea"
      >
        What do you need help with?
      </label>
      <div className="flex flex-col gap-2 rounded-xl border border-border bg-background p-3 transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
        <Textarea
          className="min-h-11 resize-none rounded-none border-0 px-1 py-0.5 text-base focus-visible:ring-0 md:text-[15px] dark:bg-transparent"
          id="automation-idea"
          onChange={(event) => setText(event.target.value)}
          placeholder={
            codeMode
              ? "For example: Every morning, tell me which pull requests I need to review."
              : "For example: Every morning, tell me which emails I need to answer."
          }
          value={text}
        />
        <Button className="self-end" disabled={!task} size="sm" type="submit">
          Continue
          <ArrowRight01Icon aria-hidden data-icon="inline-end" />
        </Button>
      </div>
      <div className="flex flex-col gap-2">
        <p className="font-medium text-[13px] text-muted-foreground">
          Or tap an idea
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          {ideas.map(({ icon: Icon, task: ideaTask, when }) => (
            <button
              className="flex flex-col gap-2 rounded-lg border border-border bg-background p-3 text-left transition-colors hover:bg-muted"
              key={when}
              onClick={() =>
                setText(
                  `${when}, ${ideaTask.charAt(0).toLowerCase()}${ideaTask.slice(1)}`
                )
              }
              type="button"
            >
              <span className="flex items-center gap-2 font-medium text-[13px] text-sidebar-accent-foreground">
                <span className="flex size-6 shrink-0 items-center justify-center rounded-sm bg-sidebar-accent text-primary">
                  <Icon aria-hidden className="size-3.5" />
                </span>
                {when}
              </span>
              <span className="text-[13px] text-foreground leading-relaxed">
                {ideaTask}
              </span>
            </button>
          ))}
        </div>
      </div>
    </form>
  );
}

function RunHistoryRow({
  run,
  maxDurationMs,
  onSelect,
}: {
  run: AutomationRunRecord;
  maxDurationMs: number;
  onSelect: (runId: string) => void;
}) {
  const durationMs = runDurationMs(run);

  return (
    <li className="flex min-w-0 items-center gap-2 py-3">
      <DialogPrimitive.Trigger
        aria-label={`Open run from ${formatSessionTimestamp(run.startedAt)}`}
        className="flex min-w-0 flex-1 items-center gap-3.5 text-left"
        onClick={() => onSelect(run.id)}
        title={`${runStatusLabel(run.status)} · ${formatSessionTimestamp(run.startedAt)}`}
      >
        {run.status === "running" ? (
          <RunStatusIcon status={run.status} />
        ) : (
          <span
            aria-label={runStatusLabel(run.status)}
            className={cn(
              "size-2 shrink-0 rounded-full",
              run.status === "failed"
                ? "bg-destructive"
                : "bg-emerald-600 dark:bg-emerald-400"
            )}
            role="img"
          />
        )}
        {run.read === false ? (
          <span
            aria-label="Unread"
            className="size-1.5 shrink-0 rounded-full bg-primary"
          />
        ) : null}
        {run.source === "webhook" ? (
          <span className="shrink-0 rounded bg-muted px-1.5 text-muted-foreground text-xs">
            Webhook
          </span>
        ) : null}
        <span
          className={cn(
            "line-clamp-1 min-w-0 flex-1 text-sm",
            run.status === "failed" ? "text-destructive" : "text-foreground/80"
          )}
        >
          {runPreviewText(run) || runStatusLabel(run.status)}
          {run.deliveryStatus === "failed" ? " · Delivery failed" : ""}
          {run.deliveryStatus === "retrying" ? " · Retrying delivery" : ""}
        </span>
        <span className="hidden w-16 shrink-0 text-muted-foreground text-xs sm:block">
          {formatSessionRelativeTime(run.startedAt)}
        </span>
        <span
          aria-hidden
          className="relative hidden h-1.5 w-24 shrink-0 rounded-full bg-muted sm:block"
        >
          <span
            className={cn(
              "absolute inset-y-0 left-0 rounded-full",
              run.status === "failed"
                ? "bg-destructive/40"
                : "bg-muted-foreground/40"
            )}
            style={{
              width: `${Math.max(3, Math.round((durationMs / maxDurationMs) * 100))}%`,
            }}
          />
        </span>
        <span className="w-16 shrink-0 whitespace-nowrap text-right text-muted-foreground text-xs tabular-nums">
          {formatRunDuration(run.startedAt, run.completedAt) ?? ""}
        </span>
      </DialogPrimitive.Trigger>
    </li>
  );
}

function RunStatusBar({
  runs,
  completedCount,
  failedCount,
}: {
  runs: AutomationRunRecord[];
  completedCount: number;
  failedCount: number;
}) {
  return (
    <div
      aria-label={`${completedCount} completed, ${failedCount} failed`}
      className="flex gap-1"
      role="img"
    >
      {runs.map((run) => (
        <span
          className={cn(
            "h-2 min-w-0 flex-1 rounded-full",
            run.status === "failed"
              ? "bg-destructive"
              : run.status === "completed"
                ? "bg-emerald-600 dark:bg-emerald-400"
                : "bg-muted-foreground/40"
          )}
          key={run.id}
        />
      ))}
    </div>
  );
}

function RunDetailPopup({
  selectedRun,
  busy,
  running,
  profileId,
  onRerun,
}: {
  selectedRun: AutomationRunRecord | undefined;
  busy: boolean;
  running: boolean;
  profileId: string;
  /** Without it a failed run has no rerun button. */
  onRerun?: () => void;
}) {
  // Tied to the run it came from, so switching runs closes it
  const [caseRunId, setCaseRunId] = useState<string | null>(null);

  // Read without useAuth: the drawer also renders where no auth provider is mounted.
  const orgRole = useContext(AuthContext)?.activeOrg?.role;

  const canSaveCase =
    canAccessIntegrationsPage(orgRole) &&
    selectedRun?.status === "completed" &&
    Boolean(selectedRun.output?.trim());

  return (
    <DialogPrimitive.Popup className="fixed inset-y-0 right-0 z-50 flex w-full max-w-3xl translate-x-0 flex-col border-border border-l bg-background shadow-xl outline-none transition-transform duration-200 ease-out has-[[data-slot=attachment-detail-panel]]:max-w-full data-[ending-style]:translate-x-full data-[starting-style]:translate-x-full motion-reduce:transition-none md:has-[[data-slot=attachment-detail-panel]:not([data-fullscreen])]:w-fit">
      <div className="flex shrink-0 items-center gap-3 border-border border-b px-4 py-3">
        {selectedRun ? <RunStatusIcon status={selectedRun.status} /> : null}
        <DialogTitle className="min-w-0 flex-1 truncate text-sm">
          {selectedRun
            ? `${runStatusLabel(selectedRun.status)} · ${formatSessionTimestamp(selectedRun.startedAt)}`
            : "Run conversation"}
        </DialogTitle>
        {selectedRun ? (
          <CopyRunIdButton key={selectedRun.id} runId={selectedRun.id} />
        ) : null}
        {canSaveCase ? (
          <Button
            aria-label="Save as test case"
            onClick={() => setCaseRunId(selectedRun?.id ?? null)}
            size="icon-sm"
            title="Save as test case"
            type="button"
            variant="ghost"
          >
            <TestTube01Icon aria-hidden className="size-4" />
          </Button>
        ) : null}
        {onRerun && selectedRun?.status === "failed" ? (
          <Button
            disabled={busy || running}
            onClick={onRerun}
            size="sm"
            variant="ghost"
          >
            Run again
          </Button>
        ) : null}
        <DialogPrimitive.Close
          render={
            <Button
              aria-label="Close run conversation"
              size="icon-sm"
              variant="ghost"
            />
          }
        >
          <Cancel01Icon aria-hidden className="size-4" />
        </DialogPrimitive.Close>
      </div>
      {selectedRun ? (
        <RunDetailBody profileId={profileId} run={selectedRun} />
      ) : null}
      {canSaveCase && selectedRun ? (
        <SaveRegressionCaseDialog
          expectedResult={selectedRun.output ?? ""}
          onOpenChange={(open) => setCaseRunId(open ? selectedRun.id : null)}
          open={caseRunId === selectedRun.id}
          profileId={profileId}
          source={{
            automationId: selectedRun.automationId,
            sourceId: selectedRun.id,
            sourceType: "automation_run",
          }}
        />
      ) : null}
    </DialogPrimitive.Popup>
  );
}

function CopyRunIdButton({ runId }: { runId: string }) {
  const [copied, setCopied] = useState(false);

  return (
    <Button
      aria-label={copied ? "Copied run ID" : "Copy run ID"}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(runId);
          setCopied(true);
        } catch {
          // Clipboard may be unavailable outside a secure context.
        }
      }}
      size="icon-sm"
      type="button"
      variant="ghost"
    >
      {copied ? (
        <CheckmarkCircle01Icon aria-hidden className="size-4" />
      ) : (
        <Copy01Icon aria-hidden className="size-4" />
      )}
    </Button>
  );
}

function RunDetailBody({
  run,
  profileId,
}: {
  run: AutomationRunRecord;
  profileId: string;
}) {
  // The run list leaves out a finished run's transcript.
  const needsTranscript = run.status !== "running" && !run.progress?.length;

  const transcript = useAutomationRunTranscriptQuery(
    run.automationId,
    run.id,
    needsTranscript
  );

  const deliveryAttempts = run.deliveryAttempts ?? 0;

  return (
    <>
      {run.deliveryStatus === "sent" && deliveryAttempts > 1 ? (
        <p className="px-4 py-2 text-muted-foreground text-sm">
          Delivered after {deliveryAttempts - 1}{" "}
          {deliveryAttempts === 2 ? "retry" : "retries"}
        </p>
      ) : null}
      {run.deliveryError ? (
        <p className="px-4 py-2 text-destructive text-sm" role="alert">
          {run.deliveryError}
          {deliveryAttempts > 1 ? ` (${deliveryAttempts} attempts)` : ""}
        </p>
      ) : null}
      {needsTranscript && transcript.error ? (
        <p className="px-4 py-2 text-destructive text-sm" role="alert">
          {formatError(transcript.error)}
        </p>
      ) : null}
      <ChatAttachmentPanelProvider key={run.id}>
        <RunConversation
          loading={needsTranscript && transcript.isPending}
          profileId={profileId}
          run={run}
          saved={needsTranscript ? transcript.data : undefined}
        />
      </ChatAttachmentPanelProvider>
    </>
  );
}

/**
 * An open file panel sits beside a 24rem conversation, the room the panel
 * column leaves for it, and the drawer grows to fit both.
 */
function RunConversation({
  run,
  saved,
  loading,
  profileId,
}: {
  run: AutomationRunRecord;
  /** The saved run with its transcript, once loaded. */
  saved: AutomationRunRecord | undefined;
  loading: boolean;
  profileId: string;
}) {
  const { isFullscreen, isOpen } = useChatAttachmentPanel();
  // A run that finishes while open keeps its streamed transcript on screen.
  const [streamed, setStreamed] = useState(run.progress);

  if (run.progress?.length && run.progress !== streamed) {
    setStreamed(run.progress);
  }

  // Until the saved transcript loads, or if it fails, show what is in hand.
  const shownRun =
    saved ?? (run.progress?.length ? run : { ...run, progress: streamed });

  return (
    <ChatMessageList
      actionsDisabled
      className={cn(
        "min-h-0",
        isFullscreen
          ? "pointer-events-none w-0 flex-none overflow-hidden opacity-0"
          : isOpen
            ? "w-96 flex-none"
            : "flex-1",
        isOpen &&
          "max-md:pointer-events-none max-md:w-0 max-md:flex-none max-md:overflow-hidden max-md:opacity-0"
      )}
      emptyMessage={
        run.status === "running"
          ? "Waiting for output…"
          : loading
            ? "Loading…"
            : "No output returned."
      }
      messages={automationRunMessages(shownRun)}
      profileId={profileId}
      readOnly
      streamActive={run.status === "running"}
      turnStartedAt={run.startedAt}
    />
  );
}

function RunPagination({
  currentPage,
  pageCount,
  pageSize,
  pageStart,
  total,
  onPageChange,
}: {
  currentPage: number;
  pageCount: number;
  pageSize: number;
  pageStart: number;
  total: number;
  onPageChange: (page: number) => void;
}) {
  if (pageCount <= 1) {
    return null;
  }

  return (
    <nav
      aria-label="Run history pages"
      className="flex items-center justify-between text-muted-foreground text-xs"
    >
      <span className="tabular-nums">
        {pageStart + 1}–{pageStart + pageSize} of {total}
      </span>
      <div className="flex gap-1">
        <Button
          disabled={currentPage === 0}
          onClick={() => onPageChange(currentPage - 1)}
          size="sm"
          variant="ghost"
        >
          Previous
        </Button>
        <Button
          disabled={currentPage >= pageCount - 1}
          onClick={() => onPageChange(currentPage + 1)}
          size="sm"
          variant="ghost"
        >
          Next
        </Button>
      </div>
    </nav>
  );
}

export function RunHistoryList({
  runs,
  busy,
  running,
  profileId,
  onRerun,
}: {
  runs: AutomationRunRecord[];
  busy: boolean;
  running: boolean;
  profileId: string;
  /** Without it a failed run has no rerun button. */
  onRerun?: () => void;
}) {
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const selectedRun = runs.find((run) => run.id === selectedRunId);
  const [page, setPage] = useState(0);
  const pageCount = Math.max(1, Math.ceil(runs.length / RUN_PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const pageStart = currentPage * RUN_PAGE_SIZE;

  const pageRuns = useMemo(
    () => runs.slice(pageStart, pageStart + RUN_PAGE_SIZE),
    [runs, pageStart]
  );

  const completedCount = runs.filter(
    (run) => run.status === "completed"
  ).length;

  const failedCount = runs.filter((run) => run.status === "failed").length;
  const maxDurationMs = Math.max(1, ...runs.map(runDurationMs));

  return (
    <DialogPrimitive.Root
      onOpenChange={setOpen}
      onOpenChangeComplete={(isOpen) => {
        if (!isOpen) {
          setSelectedRunId(null);
        }
      }}
      open={open && Boolean(selectedRun)}
    >
      <div className="space-y-4">
        <RunStatusBar
          completedCount={completedCount}
          failedCount={failedCount}
          runs={runs}
        />
        <div className="flex gap-4 text-muted-foreground text-xs">
          <span>{completedCount} completed</span>
          {failedCount > 0 ? (
            <span className="text-destructive">{failedCount} failed</span>
          ) : null}
        </div>
        <ul className="divide-y divide-border">
          {pageRuns.map((run) => (
            <RunHistoryRow
              key={run.id}
              maxDurationMs={maxDurationMs}
              onSelect={setSelectedRunId}
              run={run}
            />
          ))}
        </ul>
        <RunPagination
          currentPage={currentPage}
          onPageChange={setPage}
          pageCount={pageCount}
          pageSize={pageRuns.length}
          pageStart={pageStart}
          total={runs.length}
        />
      </div>
      <DialogPrimitive.Portal>
        <DialogOverlay className="transition-opacity duration-200 ease-out data-closed:animate-none data-open:animate-none data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 motion-reduce:transition-none" />
        <RunDetailPopup
          busy={busy}
          onRerun={onRerun}
          profileId={profileId}
          running={running}
          selectedRun={selectedRun}
        />
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function runStatusLabel(status: AutomationRunStatus): string {
  return status === "completed"
    ? "Completed"
    : status === "failed"
      ? "Failed"
      : "Running";
}

const RUN_PAGE_SIZE = 15;

function runDurationMs(run: AutomationRunRecord) {
  if (!run.completedAt) {
    return 0;
  }

  const ms = Date.parse(run.completedAt) - Date.parse(run.startedAt);

  return Number.isFinite(ms) ? Math.max(0, ms) : 0;
}

function RunStatusIcon({ status }: { status: AutomationRunStatus }) {
  const className = "size-4 shrink-0";

  if (status === "completed") {
    return (
      <CheckmarkCircle01Icon
        aria-hidden
        className={cn(className, "text-emerald-600 dark:text-emerald-400")}
      />
    );
  }

  if (status === "failed") {
    return (
      <CancelCircleIcon
        aria-hidden
        className={cn(className, "text-destructive")}
      />
    );
  }

  return (
    <Loading03Icon
      aria-hidden
      className={cn(className, "animate-spin text-muted-foreground")}
    />
  );
}

const TOOL_LIMIT_GROUPS: Array<{
  key: keyof AutomationToolLimit;
  label: string;
}> = [
  { key: "toolIds", label: "Tools" },
  { key: "mcpServerIds", label: "MCP servers" },
  { key: "composioToolkits", label: "Connectors" },
];

function ToolLimitFields({
  busy,
  limit,
  onChange,
  options,
}: {
  busy: boolean;
  limit?: AutomationToolLimit;
  onChange: (limit: AutomationToolLimit | undefined) => void;
  options: AutomationToolOptions;
}) {
  return (
    <fieldset className="grid min-w-0 gap-3">
      <legend className="mb-2 font-semibold text-sm">Tools it may use</legend>
      <label className="flex min-h-10 items-center gap-2 text-sm">
        <Switch
          aria-label="Use all of the agent's tools"
          checked={!limit}
          disabled={busy}
          onCheckedChange={(all) =>
            // Start a new limit with everything picked, so the user unticks.
            onChange(
              all
                ? undefined
                : {
                    composioToolkits: options.composioToolkits.map(
                      (item) => item.id
                    ),
                    mcpServerIds: options.mcpServerIds.map((item) => item.id),
                    toolIds: options.toolIds.map((item) => item.id),
                  }
            )
          }
        />
        All of the agent's tools
      </label>
      {limit
        ? TOOL_LIMIT_GROUPS.map(({ key, label }) =>
            options[key].length > 0 ? (
              <div className="grid gap-1.5" key={key}>
                <span className="font-medium text-muted-foreground text-xs">
                  {label}
                </span>
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  {options[key].map((item) => (
                    <label
                      className="flex min-h-9 items-center gap-2 text-sm"
                      key={item.id}
                    >
                      <Checkbox
                        checked={limit[key].includes(item.id)}
                        disabled={busy}
                        onCheckedChange={(checked) =>
                          onChange({
                            ...limit,
                            [key]: checked
                              ? [...limit[key], item.id]
                              : limit[key].filter((id) => id !== item.id),
                          })
                        }
                      />
                      {item.label}
                    </label>
                  ))}
                </div>
              </div>
            ) : null
          )
        : null}
    </fieldset>
  );
}

function DeliverySettingsFields({
  delivery,
  busy,
  onChange,
}: {
  delivery?: AutomationDelivery;
  busy: boolean;
  onChange: (delivery: AutomationDelivery | undefined) => void;
}) {
  const channel = delivery?.channel ?? "none";

  return (
    <fieldset className="grid min-w-0 gap-2">
      <legend className="mb-2 font-semibold text-sm">
        Send me the result on
      </legend>
      <div className="flex flex-wrap gap-2">
        {(["none", "telegram", "whatsapp", "email", "discord"] as const).map(
          (value) => (
            <Button
              aria-pressed={channel === value}
              className="h-auto min-h-9 rounded-full px-3 py-1 aria-pressed:border-primary aria-pressed:bg-primary/5 aria-pressed:text-foreground aria-pressed:ring-1 aria-pressed:ring-primary sm:min-h-8"
              disabled={busy}
              key={value}
              onClick={() => {
                if (value === channel) {
                  return;
                }

                if (value === "none") {
                  onChange(undefined);

                  return;
                }

                const nextDelivery: AutomationDelivery = { channel: value };

                if (value === "email" && delivery?.to) {
                  nextDelivery.to = delivery.to;
                }

                if (value === "discord" && delivery?.channelId) {
                  nextDelivery.channelId = delivery.channelId;
                }

                if (delivery?.notifyOn) {
                  nextDelivery.notifyOn = delivery.notifyOn;
                }

                onChange(nextDelivery);
              }}
              type="button"
              variant="outline"
            >
              {
                {
                  discord: "Discord",
                  email: "Email",
                  none: "Nowhere",
                  telegram: "Telegram",
                  whatsapp: "WhatsApp",
                }[value]
              }
            </Button>
          )
        )}
      </div>
      <p className="text-muted-foreground text-xs">
        Results always stay in the run history.
      </p>

      {delivery?.channel === "discord" ? (
        <Field
          hint="Leave blank to DM every paired Discord user."
          label="Discord channel ID"
        >
          <Input
            className="tabular-nums"
            disabled={busy}
            onChange={(event) => {
              const raw = event.target.value.trim();

              const channelId =
                /discord(?:app)?\.com\/channels\/[^/]+\/(\d{17,20})/i.exec(
                  raw
                )?.[1] ?? raw;

              const next = { ...delivery };

              if (channelId) {
                next.channelId = channelId;
              } else {
                delete next.channelId;
              }

              onChange(next);
            }}
            placeholder="Channel ID or discord.com/channels/…"
            value={delivery.channelId ?? ""}
          />
        </Field>
      ) : null}

      {delivery?.channel === "email" ? (
        <Field label="Email recipient">
          <Input
            disabled={busy}
            onChange={(event) =>
              onChange({
                ...delivery,
                to: event.target.value,
              })
            }
            placeholder="you@example.com"
            type="email"
            value={delivery.to ?? ""}
          />
        </Field>
      ) : null}
    </fieldset>
  );
}

function AutomationStateDot({ enabled }: { enabled: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block size-2 rounded-full",
        enabled ? "bg-emerald-500" : "bg-muted-foreground/50"
      )}
    />
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="block min-w-0">
      <span className="mb-1.5 block font-medium text-sm">{label}</span>
      {children}
      {hint ? (
        <p className="mt-1.5 text-pretty text-muted-foreground text-xs leading-relaxed">
          {hint}
        </p>
      ) : null}
    </label>
  );
}

export function ListSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div aria-busy="true" aria-label="Loading" className="space-y-2">
      {Array.from({ length: rows }).map((_, index) => (
        <div
          className="h-10 animate-pulse rounded-md bg-muted/40"
          key={index}
        />
      ))}
    </div>
  );
}
