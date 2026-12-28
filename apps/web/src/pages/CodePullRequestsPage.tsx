import type {
  CodeProject,
  CodePullRequestsResponse,
  ListCodePullRequestsParams,
} from "@nakama/core/contract";
import { buttonVariants } from "@nakama/ui/button-variants";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@nakama/ui/input-group";
import { toast } from "@nakama/ui/toast";
import { cn } from "@nakama/ui/utils";
import { useQuery } from "@tanstack/react-query";
import { PlusSignIcon, Search01Icon } from "hugeicons-react";
import { useEffect, useRef, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { useCodeProjects } from "@/components/CodeModeSidebar";
import { client, formatError } from "@/lib/client";
import { useCodeModePage } from "@/lib/code-mode";
import { PAGE_PATHS } from "@/lib/navigation";
import { queryKeys } from "@/lib/query-keys";

import { GithubPageFrame } from "@/pages/CodeGithubParts";
import {
  type Filters,
  PAGE_SIZE,
  Pager,
  PullRequestFilters,
  SortSelect,
  type View,
} from "@/pages/CodePullRequestsControls";
import {
  Loading,
  Message,
  PullRequestList,
  StateTabs,
} from "@/pages/CodePullRequestsList";
import { slowFields, useLightFirst } from "@/pages/code-pull-request.shared";
import { GithubCliSetup } from "@/pages/GithubCliSetup";

type Position = Pick<ListCodePullRequestsParams, "after" | "before" | "page">;

type Status = CodePullRequestsResponse["status"];

const FIRST_PAGE: Position = { page: 1 };

const DEFAULT_FILTERS: Filters = {
  review: "any",
  show: "everyone",
};

let remembered:
  | {
      filters: Filters;
      path: string;
      position: Position;
      search: string;
      view: View;
    }
  | undefined;

const SEARCH_MAX_LENGTH = 200;

const SEARCH_DELAY_MS = 300;

const GITHUB_SEARCH_LIMIT = 1000;

const UNCHANGED_STATUS_TEXT: Partial<Record<Status, string>> = {
  missing: "GitHub CLI not found",
  "no-access": "Your GitHub account still cannot open this repository",
  "signed-out": "GitHub CLI is not signed in",
};

function placeholderFor(
  params: ListCodePullRequestsParams,
  previous: CodePullRequestsResponse | undefined,
  before: ListCodePullRequestsParams | undefined
): CodePullRequestsResponse | undefined {
  if (!(previous && before)) {
    return undefined;
  }

  return before.state === params.state &&
    before.sort === params.sort &&
    before.search === params.search &&
    before.review === params.review &&
    before.show === params.show
    ? previous
    : {
        ...previous,
        endCursor: null,
        pullRequests: [],
        startCursor: null,
        total: 0,
      };
}

export function CodePullRequestsPage() {
  const state = useCodeModePage();

  if (state === "opening") {
    return null;
  }

  return state === "ready" ? (
    <PullRequests />
  ) : (
    <Navigate replace to={PAGE_PATHS.chat} />
  );
}

function PullRequests() {
  const { active, failed, loading, retry } = useCodeProjects();

  const [view, setView] = useState<View>(
    () =>
      remembered?.view ?? {
        sort: "updated",
        state: "open",
      }
  );

  if (active) {
    return (
      <ProjectPullRequests
        key={active.absolutePath}
        onViewChange={setView}
        project={active}
        view={view}
      />
    );
  }

  let body = <Message text="Add a project to see pull requests" />;

  if (loading) {
    body = <Loading />;
  } else if (failed) {
    body = (
      <Message
        alert
        onRetry={() => void retry()}
        text="Projects did not load"
      />
    );
  }

  return <GithubPageFrame page="pull-requests">{body}</GithubPageFrame>;
}

function useSearch(initial: string, onApply: () => void) {
  const [searchInput, setSearchInput] = useState(initial);
  const [search, setSearch] = useState(initial);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  function changeSearch(value: string) {
    setSearchInput(value);
    window.clearTimeout(timer.current);

    const next = value.trim();

    const apply = () => {
      if (next !== search) {
        setSearch(next);
        onApply();
      }
    };

    if (next) {
      timer.current = window.setTimeout(apply, SEARCH_DELAY_MS);
    } else {
      apply();
    }
  }

  return { changeSearch, search, searchInput };
}

function cappedTotal(total: number, capped: boolean) {
  return capped ? Math.min(total, GITHUB_SEARCH_LIMIT) : total;
}

function isEmptyLaterPage(
  data: CodePullRequestsResponse | undefined,
  placeholder: boolean,
  page: number
) {
  return (
    data?.status === "ready" &&
    !placeholder &&
    data.pullRequests.length === 0 &&
    page > 1
  );
}

function PagerBar({
  data,
  loading,
  onPosition,
  page,
  pages,
}: {
  data: CodePullRequestsResponse;
  loading: boolean;
  onPosition: (position: Position) => void;
  page: number;
  pages: number;
}) {
  if (data.total === 0) {
    return null;
  }

  return (
    <Pager
      hasNext={data.endCursor !== null}
      hasPrevious={page === 2 || data.startCursor !== null}
      loading={loading}
      onNext={() =>
        onPosition({ after: data.endCursor ?? undefined, page: page + 1 })
      }
      onPrevious={() =>
        onPosition(
          page === 2
            ? FIRST_PAGE
            : { before: data.startCursor ?? undefined, page: page - 1 }
        )
      }
      page={page}
      pages={pages}
    />
  );
}

function useSavedList(path: string) {
  const [saved] = useState(() =>
    remembered?.path === path ? remembered : undefined
  );

  return {
    filters: saved?.filters ?? DEFAULT_FILTERS,
    position: saved?.position ?? FIRST_PAGE,
    search: saved?.search ?? "",
  };
}

function ProjectPullRequests({
  onViewChange,
  project,
  view,
}: {
  onViewChange: (view: View) => void;
  project: CodeProject;
  view: View;
}) {
  const saved = useSavedList(project.absolutePath);

  const [filters, setFilters] = useState<Filters>(saved.filters);

  const [position, setPosition] = useState<Position>(saved.position);

  const { changeSearch, search, searchInput } = useSearch(saved.search, () =>
    setPosition(FIRST_PAGE)
  );

  useEffect(() => {
    remembered = {
      filters,
      path: project.absolutePath,
      position,
      search,
      view,
    };
  }, [filters, position, project.absolutePath, search, view]);

  const { page } = position;

  const params: ListCodePullRequestsParams = {
    ...view,
    ...filters,
    ...position,
    pageSize: PAGE_SIZE,
    path: project.absolutePath,
    search: search || undefined,
  };

  const query = useQuery({
    placeholderData: (
      previous: CodePullRequestsResponse | undefined,
      previousQuery
    ) => placeholderFor(params, previous, previousQuery?.queryKey[1]),
    queryFn: ({ signal }) => client.listCodePullRequests(params, signal),
    queryKey: queryKeys.codePullRequests(params),
    refetchOnWindowFocus: true,
    staleTime: 30_000,
  });

  const { dataUpdatedAt } = query;

  const { data, isLight, isPlaceholderData } = useLightFirst(
    query,
    queryKeys.codePullRequests(params),
    (signal) => client.listCodePullRequests({ ...params, light: 1 }, signal)
  );

  const status = data?.status ?? "ready";

  const activeFilters = (["review", "show"] as const).filter(
    (key) => filters[key] !== DEFAULT_FILTERS[key]
  ).length;

  const capped = search !== "" || activeFilters > 0;

  const total = data ? cappedTotal(data.total, capped) : 0;

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  if (isEmptyLaterPage(data, isPlaceholderData, page)) {
    setPosition(FIRST_PAGE);
  }

  function changeView(change: Partial<View>) {
    onViewChange({ ...view, ...change });
    setPosition(FIRST_PAGE);
  }

  function changeFilter(change: Partial<Filters>) {
    setFilters({ ...filters, ...change });
    setPosition(FIRST_PAGE);
  }

  async function checkAgain() {
    const result = await query.refetch();
    const unchanged = UNCHANGED_STATUS_TEXT[status];

    if (
      unchanged &&
      result.dataUpdatedAt !== dataUpdatedAt &&
      result.data?.status === status &&
      !result.isError
    ) {
      toast(unchanged);
    }
  }

  function retry() {
    if (page > 1 && !data) {
      setPosition(FIRST_PAGE);
    } else {
      void query.refetch();
    }
  }

  const error = query.isError ? (
    <Message
      alert
      busy={query.isFetching}
      onRetry={retry}
      text={formatError(query.error)}
    />
  ) : null;

  if (status !== "ready") {
    return (
      <GithubPageFrame page="pull-requests">
        {error}
        <StatusBody
          busy={query.isFetching}
          ghPath={data?.ghPath}
          onCheckAgain={() => void checkAgain()}
          status={status}
        />
      </GithubPageFrame>
    );
  }

  return (
    <GithubPageFrame
      page="pull-requests"
      toolbar={
        <div className="flex min-w-0 items-center gap-2">
          <Link
            className={cn(buttonVariants({ variant: "outline" }))}
            title="New pull request"
            to={`${PAGE_PATHS["pull-requests"]}/new`}
          >
            <PlusSignIcon aria-hidden />
            <span className="max-sm:sr-only lg:max-xl:sr-only">
              New pull request
            </span>
          </Link>
          <PullRequestFilters
            active={activeFilters}
            filters={filters}
            onChange={changeFilter}
            onClear={() => changeFilter(DEFAULT_FILTERS)}
          />
          <InputGroup className="min-w-0 sm:w-60 sm:shrink">
            <InputGroupInput
              aria-label="Search pull requests"
              maxLength={SEARCH_MAX_LENGTH}
              onChange={(event) => changeSearch(event.target.value)}
              placeholder="Search pull requests"
              value={searchInput}
            />
            <InputGroupAddon align="inline-end">
              <Search01Icon aria-hidden strokeWidth={1.75} />
            </InputGroupAddon>
          </InputGroup>
        </div>
      }
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <StateTabs
          onChange={(state) => changeView({ state })}
          state={view.state}
        />
        <SortSelect
          onChange={(sort) => changeView({ sort })}
          sort={view.sort}
        />
      </div>
      {error}
      {data ? (
        <PullRequestList
          awaitingFilter={filters.review === "awaiting"}
          loading={isPlaceholderData}
          pullRequests={data.pullRequests}
          searching={search !== "" || activeFilters > 0}
          slow={isLight ? slowFields(query.isError) : "ready"}
          state={view.state}
        />
      ) : null}
      {data || error ? null : <Loading />}
      {data ? (
        <PagerBar
          data={data}
          loading={isPlaceholderData}
          onPosition={setPosition}
          page={page}
          pages={pages}
        />
      ) : null}
    </GithubPageFrame>
  );
}

export function StatusBody({
  busy,
  ghPath,
  onCheckAgain,
  status,
}: {
  busy: boolean;
  ghPath?: string;
  onCheckAgain: () => void;
  status: Exclude<Status, "ready">;
}) {
  if (status === "no-remote") {
    return <Message text="This project has no GitHub remote" />;
  }

  if (status === "no-access") {
    return (
      <Message
        busy={busy}
        onRetry={onCheckAgain}
        text="Your GitHub account cannot open this repository"
      />
    );
  }

  return (
    <GithubCliSetup
      busy={busy}
      ghPath={ghPath}
      onCheckAgain={onCheckAgain}
      status={status}
    />
  );
}
