import type { CodePullRequestDetail } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@nakama/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@nakama/ui/popover";
import { cn } from "@nakama/ui/utils";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  CancelCircleIcon,
  CheckmarkCircle02Icon,
  Clock01Icon,
  Comment01Icon,
  MinusSignCircleIcon,
  PencilEdit02Icon,
} from "hugeicons-react";
import type { ReactNode } from "react";
import { client, formatError } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";
import type { Act } from "@/pages/CodePullRequestActions";
import { Avatar } from "@/pages/CodePullRequestThread";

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

export function PullRequestPeople({
  act,
  path,
  pullRequest,
}: {
  act: Act;
  path: string;
  pullRequest: CodePullRequestDetail;
}) {
  const { assignees, author, can, labels, reviewers } = pullRequest;

  const picker = (field: Field, selected: string[]) =>
    can.triage ? (
      <Picker
        act={act}
        author={author}
        field={field}
        path={path}
        selected={selected}
      />
    ) : null;

  return (
    <dl className="space-y-2.5 text-sm">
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
    <div className="grid grid-cols-[5rem_minmax(0,1fr)_1.5rem] items-start gap-2">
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
  act: Act;
  author: string;
  field: Field;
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

function PickerList({ act, author, field, path, selected }: PickerProps) {
  const options = useQuery({
    queryFn: ({ signal }) => client.getCodePullRequestOptions(path, signal),
    queryKey: queryKeys.codePullRequestOptions(path),
    staleTime: 5 * 60_000,
  });

  // oxlint-disable-next-line react-doctor/query-mutation-missing-invalidation -- act() reloads the pull request after every write.
  const toggle = useMutation({
    mutationFn: (name: string) =>
      act({ action: "toggle", field, name, on: !selected.includes(name) }),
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
      {toggle.isError ? (
        <p className="px-2 py-1.5 text-destructive text-sm" role="alert">
          {formatError(toggle.error)}
        </p>
      ) : null}
      <CommandList className="mt-2 px-1">
        <CommandEmpty>Nothing found</CommandEmpty>
        {rows.map(({ color, name }) => (
          <CommandItem
            data-checked={chosen.has(name)}
            disabled={toggle.isPending}
            key={name}
            onSelect={() => toggle.mutate(name)}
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
