import type { CodePullRequestReviewer } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@nakama/ui/command";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@nakama/ui/popover";
import { toast } from "@nakama/ui/toast";
import { cn } from "@nakama/ui/utils";
import { useMutation, useMutationState, useQuery } from "@tanstack/react-query";
import {
  ArrowDown01Icon,
  CancelCircleIcon,
  CheckmarkCircle02Icon,
  Clock01Icon,
  Comment01Icon,
  MinusSignCircleIcon,
  PencilEdit02Icon,
  RecordIcon,
  Tick02Icon,
} from "hugeicons-react";
import { type ReactNode, useState } from "react";
import { Link } from "react-router-dom";
import { client, formatError } from "@/lib/client";
import { PAGE_PATHS } from "@/lib/navigation";
import { queryKeys } from "@/lib/query-keys";
import { Avatar } from "@/pages/CodeGithubParts";

const REVIEWER_STATES = {
  approved: {
    className: "text-emerald-600 dark:text-emerald-400",
    icon: CheckmarkCircle02Icon,
    label: "Approved",
  },
  "changes-requested": {
    className: "text-destructive",
    icon: CancelCircleIcon,
    label: "Changes requested",
  },
  commented: {
    className: "text-muted-foreground",
    icon: Comment01Icon,
    label: "Commented",
  },
  dismissed: {
    className: "text-muted-foreground",
    icon: MinusSignCircleIcon,
    label: "Dismissed",
  },
  pending: {
    className: "text-amber-600 dark:text-amber-400",
    icon: Clock01Icon,
    label: "Pending",
  },
} as const;

type Field = "assignee" | "label" | "reviewer";

export type PeopleToggle = (change: {
  field: Field;
  name: string;
  on: boolean;
}) => Promise<void>;

interface Toggle {
  color?: string;
  field: Field;
  name: string;
  on: boolean;
}

function isToggle(value: unknown): value is Toggle {
  return value instanceof Object && "field" in value;
}

export function useToggles(target: string, onToggle: PeopleToggle) {
  const mutationKey = ["codeToggle", target];

  // oxlint-disable-next-line react-doctor/query-mutation-missing-invalidation -- onToggle() reloads the data after every write.
  const { mutate } = useMutation({
    mutationFn: ({ field, name, on }: Toggle) => onToggle({ field, name, on }),
    mutationKey,
    onError: (error) => toast(formatError(error)),
    scope: { id: mutationKey.join(":") },
  });

  const toggles = useMutationState({
    filters: { exact: true, mutationKey, status: "pending" },
    select: ({ state }) => state.variables,
  }).filter(isToggle);

  return { toggle: mutate, toggles };
}

export function applyToggles(names: string[], toggles: Toggle[], field: Field) {
  let next = names;

  for (const { field: changed, name, on } of toggles) {
    if (changed === field) {
      const others = next.filter((item) => item !== name);

      const present = others.length < next.length;

      next = on ? (present ? next : [...next, name]) : others;
    }
  }

  return next;
}

export interface StatusOption {
  label: string;
  onPick?: () => void;
  onSubmit: () => Promise<void> | void;
  title?: string;
}

export function StatusButton({ options }: { options: StatusOption[] }) {
  const [picked, setPicked] = useState<string | null>(null);

  // oxlint-disable-next-line react-doctor/query-mutation-missing-invalidation -- act() reloads the page after every write.
  const submit = useMutation({
    mutationFn: async (option: StatusOption) => option.onSubmit(),
  });

  const current = options.find(({ label }) => label === picked) ?? options[0];

  if (!current) {
    return null;
  }

  const split = options.length > 1;

  return (
    <div>
      <div className="flex">
        <Button
          className={cn(
            "min-w-0 flex-1 bg-clip-border focus-visible:ring-inset",
            split && "rounded-r-none active:not-aria-[haspopup]:scale-100"
          )}
          disabled={submit.isPending}
          onClick={() => submit.mutate(current)}
          type="button"
          variant="outline"
        >
          <span className="truncate">{current.title ?? current.label}</span>
        </Button>
        {split ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  aria-label="Status action"
                  className="rounded-l-none border-l-0 bg-clip-border px-2 focus-visible:ring-inset"
                  disabled={submit.isPending}
                  type="button"
                  variant="outline"
                >
                  <ArrowDown01Icon aria-hidden />
                </Button>
              }
            />
            <DropdownMenuContent align="end" className="w-56">
              {options.map((option) => (
                <DropdownMenuItem
                  key={option.label}
                  onClick={() => {
                    submit.reset();
                    setPicked(option.label);
                    option.onPick?.();
                  }}
                >
                  <Tick02Icon
                    aria-hidden
                    className={cn(option !== current && "invisible")}
                  />
                  {option.label}
                  {option === current ? (
                    <span className="sr-only">Selected</span>
                  ) : null}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      {submit.isError ? (
        <p className="mt-2 text-destructive text-sm" role="alert">
          {formatError(submit.error)}
        </p>
      ) : null}
    </div>
  );
}

export function PullRequestPeople({
  assignees: savedAssignees,
  author,
  labels: savedLabels,
  number,
  onToggle,
  path,
  reviewers: savedReviewers,
  triage,
}: {
  assignees: string[];
  author: string;
  labels: { color: string; name: string }[];
  number: number;
  onToggle: PeopleToggle;
  path: string;
  reviewers?: CodePullRequestReviewer[];
  triage: boolean;
}) {
  const { toggle, toggles } = useToggles(`${path}#${number}`, onToggle);
  const assignees = applyToggles(savedAssignees, toggles, "assignee");

  const labels = applyToggles(
    savedLabels.map(({ name }) => name),
    toggles,
    "label"
  ).map((name) => ({
    color:
      savedLabels.find((label) => label.name === name)?.color ??
      toggles.findLast((change) => change.name === name)?.color ??
      "999999",
    name,
  }));

  const reviewers =
    savedReviewers &&
    toggles.reduce<CodePullRequestReviewer[]>((list, { field, name, on }) => {
      if (field !== "reviewer") {
        return list;
      }

      const others = list.filter(
        (reviewer) => reviewer.kind !== "user" || reviewer.name !== name
      );

      return on
        ? [...others, { kind: "user", name, state: "pending" }]
        : others;
    }, savedReviewers);

  const picker = (field: Field, selected: string[]) =>
    triage ? (
      <Picker
        author={author}
        field={field}
        onToggle={toggle}
        path={path}
        selected={selected}
      />
    ) : null;

  return (
    <dl className="space-y-4 text-sm">
      {reviewers ? (
        <Row
          action={picker(
            "reviewer",
            reviewers.flatMap(({ kind, name, state }) =>
              kind === "user" && state === "pending" ? [name] : []
            )
          )}
          empty={reviewers.length === 0}
          title="Reviewers"
        >
          {reviewers.map(({ kind, name, state }) => (
            <span
              className="flex min-w-0 items-center gap-2"
              key={`${kind}:${name}`}
            >
              <Avatar name={name} team={kind === "team"} />
              <span className="truncate">{name}</span>
              <ReviewerState state={state} />
            </span>
          ))}
        </Row>
      ) : null}
      <Row
        action={picker("assignee", assignees)}
        empty={assignees.length === 0}
        title="Assignees"
      >
        {assignees.map((name) => (
          <span className="flex min-w-0 items-center gap-2" key={name}>
            <Avatar name={name} />
            <span className="truncate">{name}</span>
          </span>
        ))}
      </Row>
      <Row
        action={picker(
          "label",
          labels.map(({ name }) => name)
        )}
        empty={labels.length === 0}
        title="Labels"
      >
        <span className="flex flex-wrap gap-1.5">
          {labels.map(({ color, name }) => (
            <span
              className="inline-flex max-w-full items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs"
              key={name}
            >
              <LabelDot color={color} />
              <span className="truncate">{name}</span>
            </span>
          ))}
        </span>
      </Row>
    </dl>
  );
}

export function PullRequestIssues({
  closingIssueCount,
  closingIssues,
  repository,
}: {
  closingIssueCount: number;
  closingIssues: {
    number: number;
    repository: string;
    state: "closed" | "open";
    title: string;
    url: string;
  }[];
  repository: string;
}) {
  if (closingIssues.length === 0) {
    return null;
  }

  const hidden = closingIssueCount - closingIssues.length;

  return (
    <div className="grid grid-cols-[6rem_minmax(0,1fr)] items-start gap-3 text-sm">
      <p className="leading-6 text-muted-foreground">Issues</p>
      <div className="min-w-0 space-y-1">
        {closingIssues.map((issue) => {
          const same = issue.repository === repository;

          const text = (
            <>
              <RecordIcon
                aria-hidden
                className={cn(
                  "mt-0.5 size-3.5 shrink-0",
                  issue.state === "closed"
                    ? "text-muted-foreground"
                    : "text-primary"
                )}
              />
              <span className="min-w-0 truncate" title={issue.title}>
                {same ? "#" : `${issue.repository}#`}
                {issue.number} {issue.title}
              </span>
            </>
          );

          return same ? (
            <Link
              className="flex min-w-0 items-center gap-2 rounded-md leading-6 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              key={`${issue.repository}#${issue.number}`}
              to={`${PAGE_PATHS.issues}/${issue.number}`}
            >
              {text}
            </Link>
          ) : (
            <a
              className="flex min-w-0 items-center gap-2 rounded-md leading-6 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              href={issue.url}
              key={`${issue.repository}#${issue.number}`}
              rel="noopener noreferrer"
              target="_blank"
            >
              {text}
            </a>
          );
        })}
        {hidden > 0 ? (
          <p className="text-muted-foreground text-xs">
            {hidden} more on GitHub
          </p>
        ) : null}
      </div>
    </div>
  );
}

function ReviewerState({ state }: { state: keyof typeof REVIEWER_STATES }) {
  const { className, icon: Icon, label } = REVIEWER_STATES[state];

  return (
    <span
      aria-label={label}
      className={cn("shrink-0", className)}
      role="img"
      title={label}
    >
      <Icon aria-hidden className="size-4" />
    </span>
  );
}

function Row({
  action,
  children,
  empty,
  title,
}: {
  action: ReactNode;
  children: ReactNode;
  empty: boolean;
  title: string;
}) {
  return (
    <div className="grid grid-cols-[6rem_minmax(0,1fr)_1.5rem] items-start gap-3">
      <dt className="leading-6 text-muted-foreground">{title}</dt>
      <dd className="min-w-0 space-y-1.5 leading-6">
        {empty ? <span className="text-muted-foreground">None</span> : children}
      </dd>
      {action}
    </div>
  );
}

function LabelDot({ color }: { color: string }) {
  return (
    <span
      aria-hidden
      className="size-2 shrink-0 rounded-full"
      style={{ backgroundColor: `#${color}` }}
    />
  );
}

const PICKER_LABELS: Record<Field, string> = {
  assignee: "Edit assignees",
  label: "Edit labels",
  reviewer: "Edit reviewers",
};

interface PickerProps {
  author?: string;
  field: Field;
  onToggle: (toggle: Toggle) => void;
  path: string;
  selected: string[];
}

function Picker(props: PickerProps) {
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            aria-label={PICKER_LABELS[props.field]}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <PencilEdit02Icon aria-hidden />
          </Button>
        }
      />
      <PopoverContent align="end" className="w-64 min-w-64">
        <PickerList {...props} />
      </PopoverContent>
    </Popover>
  );
}

export function PickerList({
  author,
  field,
  onToggle,
  path,
  selected,
}: PickerProps) {
  const options = useQuery({
    queryFn: ({ signal }) => client.getCodePullRequestOptions(path, signal),
    queryKey: queryKeys.codePullRequestOptions(path),
    staleTime: (query) =>
      query.state.data?.status === "ready" ? 5 * 60_000 : 0,
  });

  if (options.isPending) {
    return (
      <p className="p-3 text-muted-foreground text-sm" role="status">
        Loading…
      </p>
    );
  }

  if (options.isError || options.data.status !== "ready") {
    return (
      <p className="p-3 text-destructive text-sm" role="alert">
        {options.isError
          ? formatError(options.error)
          : "GitHub did not send the list."}
      </p>
    );
  }

  const { hiddenLabels, hiddenPeople, labels, people } = options.data;
  const hidden = field === "label" ? hiddenLabels : hiddenPeople;

  const rows =
    field === "label"
      ? labels
      : people
          .filter((name) => field === "assignee" || name !== author)
          .map((name) => ({ color: null, name }));

  const chosen = new Set(selected);

  return (
    <Command>
      <CommandInput aria-label={PICKER_LABELS[field]} placeholder="Search" />
      <CommandList className="mt-2 px-1">
        <CommandEmpty>Nothing found</CommandEmpty>
        {rows.map(({ color, name }) => (
          <CommandItem
            data-checked={chosen.has(name)}
            key={name}
            onSelect={() =>
              onToggle({
                color: color ?? undefined,
                field,
                name,
                on: !chosen.has(name),
              })
            }
            value={name}
          >
            {color === null ? (
              <Avatar className="size-5" name={name} />
            ) : (
              <LabelDot color={color} />
            )}
            <span className="truncate">{name}</span>
            {chosen.has(name) ? (
              <span className="sr-only">Selected</span>
            ) : null}
          </CommandItem>
        ))}
      </CommandList>
      {hidden > 0 ? (
        <p className="px-2 py-1.5 text-muted-foreground text-xs">
          {hidden} more on GitHub
        </p>
      ) : null}
    </Command>
  );
}
