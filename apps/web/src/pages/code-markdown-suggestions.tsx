import type {
  CodeEmojisResponse,
  CodeSuggestionsResponse,
  ListCodeSuggestionsParams,
} from "@nakama/core/contract";
import { cn } from "@nakama/ui/utils";
import { useQuery } from "@tanstack/react-query";
import { GitPullRequestIcon, RecordIcon } from "hugeicons-react";
import { type ReactNode, useEffect, useState } from "react";
import { useCodeProjects } from "@/components/CodeModeSidebar";
import { client, formatError } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";
import { Avatar } from "@/pages/CodeGithubParts";
import { useEmojis } from "@/pages/code-pull-request.shared";

export type Mark = "/" | "@" | "#" | ":";

const LANGUAGE_NAMES = new Map([
  ["C#", "csharp"],
  ["C++", "cpp"],
  ["No syntax", ""],
]);

const LANGUAGES = [
  "No syntax",
  "C",
  "C#",
  "C++",
  "CoffeeScript",
  "CSS",
  "Dart",
  "DM",
  "Elixir",
  "Go",
  "Groovy",
  "HTML",
  "Java",
  "JavaScript",
  "Kotlin",
  "Objective-C",
  "Perl",
  "PHP",
  "PowerShell",
  "Python",
  "Ruby",
  "Rust",
  "Scala",
  "Shell",
  "Swift",
  "TypeScript",
];

const TABLE_SIZES = [1, 2, 3, 4, 5];

function tableRow(cell: string, columns: number) {
  return `|${`${cell}|`.repeat(columns)}`;
}

const SNIPPETS: Suggestion[] = [
  {
    before: "",
    key: "alert",
    label: "Alert",
    next: ["Note", "Tip", "Important", "Warning", "Caution"].map((label) => ({
      before: `> [!${label.toUpperCase()}]\n> `,
      key: label,
      label,
    })),
  },
  {
    before: "",
    key: "code",
    label: "Code block",
    next: LANGUAGES.map((label) => ({
      after: "\n```",
      before: `\`\`\`${LANGUAGE_NAMES.get(label) ?? label.toLowerCase()}\n`,
      key: label,
      label,
    })),
  },
  {
    after: "\n\n</p>\n</details>",
    before: "<details><summary>Details</summary>\n<p>\n\n",
    key: "details",
    label: "Details",
  },
  { before: "", key: "replies", label: "Saved replies", replies: true },
  {
    before: "",
    key: "table",
    label: "Table",
    next: TABLE_SIZES.map((columns) => ({
      before: "",
      key: `${columns}`,
      label: columns === 1 ? "1 column" : `${columns} columns`,
      next: TABLE_SIZES.map((rows) => ({
        before: [
          tableRow(" Header ", columns),
          tableRow("--------", columns),
          ...Array.from({ length: rows }, () => tableRow(" Cell ", columns)),
        ].join("\n"),
        key: `${columns}x${rows}`,
        label: rows === 1 ? "1 row" : `${rows} rows`,
      })),
    })),
  },
];

const SUGGESTIONS_SHOWN = 5;

const ISSUES_SHOWN = 8;

const SUGGEST_DELAY_MS = 250;

export const SUGGEST_STALE_MS = 60_000;

interface Trigger {
  end: number;
  mark: Mark;
  query: string;
  start: number;
}

export interface Suggestion {
  after?: string;
  before: string;
  detail?: string;
  icon?: ReactNode;
  key: string;
  label: string;
  next?: Suggestion[];
  number?: number;
  replies?: boolean;
}

export function findTrigger(value: string, caret: number): Trigger | null {
  const line = value.slice(value.lastIndexOf("\n", caret - 1) + 1, caret);

  const [, mark, query] =
    /(?:^|[\s([])([@#])([\w./-]*)$/.exec(line) ??
    /(?:^|[\s([])(:)([\w+-]*)$/.exec(line) ??
    /^(\/)([a-z ]*)$/i.exec(line) ??
    [];

  if (
    query === undefined ||
    !(mark === "@" || mark === "#" || mark === "/" || mark === ":")
  ) {
    return null;
  }

  return { end: caret, mark, query, start: caret - query.length - 1 };
}

function matches(query: string, ...texts: (string | null)[]) {
  return texts.some((text) => text?.toLowerCase().includes(query));
}

function emojiItems(emojis: CodeEmojisResponse["emojis"], query: string) {
  const names = emojis.filter(({ name }) => name.includes(query));

  names.sort(
    (one, two) =>
      Number(two.name.startsWith(query)) - Number(one.name.startsWith(query))
  );

  return names
    .slice(0, SUGGESTIONS_SHOWN)
    .map(({ emoji, name }): Suggestion => ({
      before: `${emoji} `,
      icon: <span aria-hidden>{emoji}</span>,
      key: name,
      label: name,
    }));
}

function peopleItems(people: CodeSuggestionsResponse["people"], query: string) {
  const items = new Map<string, Suggestion>();

  people.sort(
    (one, two) =>
      Number(two.login.toLowerCase().startsWith(query)) -
      Number(one.login.toLowerCase().startsWith(query))
  );

  for (const { login, name } of people) {
    if (matches(query, login, name) && !items.has(login)) {
      items.set(login, {
        before: `@${login} `,
        detail: name && name !== login ? name : undefined,
        icon: <Avatar className="size-5" name={login} />,
        key: login,
        label: login,
      });
    }
  }

  return [...items.values()];
}

type SuggestedReference = CodeSuggestionsResponse["references"][number];

function referenceItem({
  kind,
  number,
  state,
  title,
}: SuggestedReference): Suggestion {
  const Icon = kind === "issue" ? RecordIcon : GitPullRequestIcon;
  const key = `#${number}`;

  return {
    before: `${key} `,
    detail: key,
    icon: (
      <Icon
        aria-label={`${state} ${kind === "issue" ? "issue" : "pull request"}`}
        className={cn(
          "size-4 shrink-0",
          state === "open"
            ? "text-emerald-600 dark:text-emerald-400"
            : "text-violet-600 dark:text-violet-400"
        )}
      />
    ),
    key,
    label: title,
    number,
  };
}

function referenceItems(
  references: SuggestedReference[],
  query: string,
  issuesOnly: boolean,
  waiting: boolean
) {
  const items = new Map<number, Suggestion>();

  references.sort(
    (one, two) =>
      Number(String(two.number) === query) -
      Number(String(one.number) === query)
  );

  for (const reference of references) {
    const { kind, number, title } = reference;

    const fits =
      (kind === "issue" || !issuesOnly) &&
      (String(number).startsWith(query) || matches(query, title));

    if (fits && !items.has(number)) {
      items.set(number, referenceItem(reference));
    }
  }

  const found = [...items.values()];

  return waiting && found.at(0)?.key !== `#${query}` ? [] : found;
}

function suggestionsFor(
  mark: Mark | undefined,
  query: string,
  data: Pick<CodeSuggestionsResponse, "people" | "references"> & {
    emojis: CodeEmojisResponse["emojis"];
    issuesOnly: boolean;
    waiting: boolean;
  }
) {
  switch (mark) {
    case ":":
      return emojiItems(data.emojis, query);
    case "/":
      return SNIPPETS.filter(({ label }) =>
        ` ${label.toLowerCase()}`.includes(` ${query}`)
      );
    case "@":
      return peopleItems(data.people, query);
    case "#":
      return referenceItems(
        data.references,
        query,
        data.issuesOnly,
        data.waiting
      );
    default:
      return [];
  }
}

function emptyMessage(loading: boolean, error: Error | null, none: boolean) {
  if (loading) {
    return "Loading";
  }

  if (error) {
    return formatError(error);
  }

  return none ? "No suggestions" : null;
}

function useGithubSuggestions(
  kind: ListCodeSuggestionsParams["kind"],
  query: string,
  wanted: boolean
) {
  const { active } = useCodeProjects();
  const path = active?.absolutePath ?? "";
  const enabled = path !== "" && wanted;
  const [search, setSearch] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => setSearch(query), SUGGEST_DELAY_MS);

    return () => clearTimeout(timer);
  }, [query]);

  const options = (text: string) => ({
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      client.listCodeSuggestions({ kind, path, search: text }, signal),
    queryKey: queryKeys.codeSuggestions({ kind, path, search: text }),
    staleTime: SUGGEST_STALE_MS,
  });

  const settled = search === query;

  const recent = useQuery({ ...options(""), enabled });

  const found = useQuery({
    ...options(search),
    enabled: enabled && search !== "" && settled,
  });

  const results = settled && query ? [recent, found] : [recent];

  return {
    enabled,
    error: recent.error ?? found.error,
    loading: recent.isLoading || found.isLoading || (query !== "" && !settled),
    none: query === "" || recent.data?.status !== "ready",
    people: results.flatMap(({ data }) => data?.people ?? []),
    references: results.flatMap(({ data }) => data?.references ?? []),
    searched: settled && found.data?.status === "ready",
  };
}

export function useCodeSuggestions(
  trigger: Pick<Trigger, "mark" | "query"> | null,
  issuesOnly = false
) {
  const mark = trigger?.mark;
  const query = trigger?.query.toLowerCase() ?? "";
  const kind = mark === "@" ? "people" : issuesOnly ? "issues" : "references";

  const github = useGithubSuggestions(
    kind,
    query,
    mark === "@" || mark === "#"
  );

  const emojis = useEmojis(mark === ":");

  const items = suggestionsFor(mark, query, {
    emojis: emojis.data?.emojis ?? [],
    issuesOnly,
    people: github.people,
    references: github.references,
    waiting: /^\d+$/.test(query) && !github.searched,
  });

  let message: string | null = null;

  if (items.length === 0 && github.enabled) {
    message = emptyMessage(github.loading, github.error, github.none);
  } else if (items.length === 0 && mark === ":") {
    message = emptyMessage(emojis.isLoading, emojis.error, false);
  }

  return {
    items: items.slice(0, issuesOnly ? ISSUES_SHOWN : SUGGESTIONS_SHOWN),
    message,
  };
}
