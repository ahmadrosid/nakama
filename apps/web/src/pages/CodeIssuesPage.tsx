import type {
  CodeIssuesResponse,
  CodeProject,
  ListCodeIssuesParams,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { buttonVariants } from "@nakama/ui/button-variants";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@nakama/ui/input-group";
import { toast } from "@nakama/ui/toast";
import { cn } from "@nakama/ui/utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LinkSquare02Icon, PlusSignIcon, Search01Icon } from "hugeicons-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Navigate } from "react-router-dom";
import { useCodeProjects } from "@/components/CodeModeSidebar";
import { client, formatError } from "@/lib/client";
import { useCodeModePage } from "@/lib/code-mode";
import { PAGE_PATHS } from "@/lib/navigation";
import { queryKeys } from "@/lib/query-keys";
import { IssueFilters, IssueSort, IssueTabs } from "@/pages/CodeIssuesControls";
import { IssueList, ListLoading } from "@/pages/CodeIssuesList";
import { NewIssueDialog } from "@/pages/CodeNewIssueDialog";
import { Pager } from "@/pages/CodePullRequestsControls";
import { Message } from "@/pages/CodePullRequestsList";
import { RepositoryContext } from "@/pages/code-pull-request.shared";
import { GithubCliSetup } from "@/pages/GithubCliSetup";

export type IssuePosition = Pick<
  ListCodeIssuesParams,
  "after" | "before" | "last" | "page"
>;

export interface IssueView {
  pageSize: ListCodeIssuesParams["pageSize"];
  sort: ListCodeIssuesParams["sort"];
  state: ListCodeIssuesParams["state"];
}

export interface IssueFilterValues {
  assignee: string;
  label: string;
  show: NonNullable<ListCodeIssuesParams["show"]>;
}

const FIRST_PAGE: IssuePosition = { page: 1 };

const DEFAULT_FILTERS: IssueFilterValues = {
  assignee: "",
  label: "",
  show: "everyone",
};

const SEARCH_MAX_LENGTH = 200;

const SEARCH_DELAY_MS = 300;

const GITHUB_SEARCH_LIMIT = 1000;

const UNCHANGED_STATUS_TEXT: Partial<Record<Status, string>> = {
  missing: "GitHub CLI not found",
  "no-access": "Your GitHub account still cannot open this repository",
  "signed-out": "GitHub CLI is not signed in",
};

type Status = CodeIssuesResponse["status"];

let remembered:
  | {
      filters: IssueFilterValues;
      path: string;
      position: IssuePosition;
      search: string;
      view: IssueView;
    }
  | undefined;

export function CodeIssuesPage() {
  const state = useCodeModePage();

  if (state === "opening") {
    return null;
  }

  return state === "ready" ? (
    <Issues />
  ) : (
    <Navigate replace to={PAGE_PATHS.chat} />
  );
}

export function IssueStatusBody({
  busy,
  ghPath,
  onCheckAgain,
  repository,
  status,
}: {
  busy: boolean;
  ghPath?: string;
  onCheckAgain: () => void;
  repository?: string | null;
  status: Exclude<Status, "ready">;
}) {
  if (status === "issues-disabled") {
    return (
      <div className="flex flex-col items-center gap-3 px-4 py-16 text-center">
        <p className="text-muted-foreground text-sm">
          Issues are turned off for this repository
        </p>
        {repository ? (
          <a
            className={buttonVariants({ size: "sm", variant: "outline" })}
            href={`https://github.com/${repository}/issues`}
            rel="noopener noreferrer"
            target="_blank"
          >
            <LinkSquare02Icon aria-hidden className="size-4" />
            Open on GitHub
          </a>
        ) : null}
      </div>
    );
  }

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

function Issues() {
  const { active, failed, loading, retry } = useCodeProjects();

  const [view, setView] = useState<IssueView>(
    () =>
      remembered?.view ?? {
        pageSize: 25,
        sort: "newest",
        state: "open",
      }
  );

  if (active) {
    return (
      <ProjectIssues
        key={active.absolutePath}
        onViewChange={setView}
        project={active}
        view={view}
      />
    );
  }

  let body = <Message text="Add a project to see issues" />;

  if (loading) {
    body = <ListLoading />;
  } else if (failed) {
    body = (
      <Message
        alert
        onRetry={() => void retry()}
        text="Projects did not load"
      />
    );
  }

  return <PageFrame>{body}</PageFrame>;
}

function placeholderFor(
  params: ListCodeIssuesParams,
  previous: CodeIssuesResponse | undefined,
  before: ListCodeIssuesParams | undefined
): CodeIssuesResponse | undefined {
  if (!(previous && before)) {
    return undefined;
  }

  return before.state === params.state &&
    before.sort === params.sort &&
    before.pageSize === params.pageSize &&
    before.search === params.search &&
    before.assignee === params.assignee &&
    before.label === params.label &&
    before.show === params.show
    ? previous
    : {
        ...previous,
        endCursor: null,
        issues: [],
        startCursor: null,
        total: 0,
      };
}

function cappedTotal(total: number, capped: boolean) {
  return capped ? Math.min(total, GITHUB_SEARCH_LIMIT) : total;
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

function useCountsStale(
  current: IssueFilterValues & { search: string },
  placeholder: boolean,
  data: CodeIssuesResponse | undefined
) {
  const settled = useRef(current);

  useEffect(() => {
    if (data && !placeholder) {
      settled.current = current;
    }
  });

  return (
    placeholder &&
    (settled.current.assignee !== current.assignee ||
      settled.current.label !== current.label ||
      settled.current.show !== current.show ||
      settled.current.search !== current.search)
  );
}

function countFilters(filters: IssueFilterValues) {
  return (["assignee", "label", "show"] as const).filter(
    (key) => filters[key] !== DEFAULT_FILTERS[key]
  ).length;
}

function IssuesToolbar({
  filters,
  onFilter,
  onNew,
  onSearch,
  path,
  ready,
  searchInput,
}: {
  filters: IssueFilterValues;
  onFilter: (change: Partial<IssueFilterValues>) => void;
  onNew: () => void;
  onSearch: (value: string) => void;
  path: string;
  ready: boolean;
  searchInput: string;
}) {
  return (
    <div className="flex items-center gap-2">
      <Button disabled={!ready} onClick={onNew} type="button" variant="outline">
        <PlusSignIcon aria-hidden />
        <span className="max-sm:sr-only">New issue</span>
      </Button>
      <IssueFilters
        active={countFilters(filters)}
        filters={filters}
        onChange={onFilter}
        onClear={() => onFilter(DEFAULT_FILTERS)}
        path={path}
      />
      <InputGroup className="sm:max-w-60">
        <InputGroupInput
          aria-label="Search issues"
          maxLength={SEARCH_MAX_LENGTH}
          onChange={(event) => onSearch(event.target.value)}
          placeholder="Search issues"
          value={searchInput}
        />
        <InputGroupAddon align="inline-end">
          <Search01Icon aria-hidden strokeWidth={1.75} />
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}

function IssuesPager({
  data,
  loading,
  onMove,
  onPageSizeChange,
  page,
  pageSize,
  total,
}: {
  data: CodeIssuesResponse;
  loading: boolean;
  onMove: (position: IssuePosition) => void;
  onPageSizeChange: (pageSize: ListCodeIssuesParams["pageSize"]) => void;
  page: number;
  pageSize: ListCodeIssuesParams["pageSize"];
  total: number;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <Pager
      hasNext={page * pageSize < total}
      hasPrevious={page === 2 || data.startCursor !== null}
      loading={loading}
      noun="issues"
      onFirst={() => onMove(FIRST_PAGE)}
      onLast={() =>
        onMove({
          last: total - (pages - 1) * pageSize,
          page: pages,
        })
      }
      onNext={() =>
        onMove({ after: data.endCursor ?? undefined, page: page + 1 })
      }
      onPageSizeChange={onPageSizeChange}
      onPrevious={() =>
        onMove(
          page === 2
            ? FIRST_PAGE
            : { before: data.startCursor ?? undefined, page: page - 1 }
        )
      }
      page={page}
      pageSize={pageSize}
      pages={pages}
    />
  );
}

function useToggleAssignee(path: string, repository: string | null) {
  const queryClient = useQueryClient();

  return async (number: number, name: string, on: boolean) => {
    if (!repository) {
      throw new Error("GitHub did not save the change.");
    }

    try {
      await client.actOnCodeIssue(
        { number, path, repository },
        { action: "toggle", field: "assignee", name, on }
      );
    } finally {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["codeIssues"] }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.codeIssue(path, number),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.codeIssueTimeline(path, number),
        }),
      ]);
    }
  };
}

function LoadedIssues({
  capped,
  data,
  loading,
  onMove,
  onPageSizeChange,
  page,
  path,
  view,
}: {
  capped: boolean;
  data: CodeIssuesResponse;
  loading: boolean;
  onMove: (position: IssuePosition) => void;
  onPageSizeChange: (pageSize: ListCodeIssuesParams["pageSize"]) => void;
  page: number;
  path: string;
  view: IssueView;
}) {
  const { canTriage, issues, repository, total } = data;
  const toggleAssignee = useToggleAssignee(path, repository);

  return (
    <>
      <IssueList
        canTriage={canTriage && repository !== null}
        issues={issues}
        loading={loading}
        onToggleAssignee={toggleAssignee}
        path={path}
        repository={repository}
        searching={capped}
        state={view.state}
      />
      {total > 0 ? (
        <IssuesPager
          data={data}
          loading={loading}
          onMove={onMove}
          onPageSizeChange={onPageSizeChange}
          page={page}
          pageSize={view.pageSize}
          total={cappedTotal(total, capped)}
        />
      ) : null}
    </>
  );
}

function useIssueList(params: ListCodeIssuesParams) {
  return useQuery({
    placeholderData: (
      previous: CodeIssuesResponse | undefined,
      previousQuery
    ) => placeholderFor(params, previous, previousQuery?.queryKey[1]),
    queryFn: ({ signal }) => client.listCodeIssues(params, signal),
    queryKey: queryKeys.codeIssues(params),
    refetchOnWindowFocus: true,
    staleTime: 30_000,
  });
}

function useCheckAgain(query: ReturnType<typeof useIssueList>, path: string) {
  const queryClient = useQueryClient();
  const status = query.data?.status ?? "ready";

  async function check() {
    const result = await query.refetch();
    const unchanged = UNCHANGED_STATUS_TEXT[status];

    if (unchanged && result.data?.status === status && !result.isError) {
      toast(unchanged);
    }

    if (result.data?.status === "ready") {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.codePullRequestOptions(path),
      });
    }
  }

  return () => void check();
}

function isEmptyPage({
  data,
  isPlaceholderData,
}: ReturnType<typeof useIssueList>) {
  return (
    data?.status === "ready" && !isPlaceholderData && data.issues.length === 0
  );
}

function NewIssue({
  canTriage = false,
  onClose,
  path,
  repository,
}: {
  canTriage?: boolean;
  onClose: () => void;
  path: string;
  repository: string | null;
}) {
  return repository ? (
    <RepositoryContext value={repository}>
      <NewIssueDialog
        canTriage={canTriage}
        onClose={onClose}
        path={path}
        repository={repository}
      />
    </RepositoryContext>
  ) : null;
}

function ProjectIssues({
  onViewChange,
  project,
  view,
}: {
  onViewChange: (view: IssueView) => void;
  project: CodeProject;
  view: IssueView;
}) {
  const saved = useSavedList(project.absolutePath);

  const [filters, setFilters] = useState<IssueFilterValues>(saved.filters);

  const [position, setPosition] = useState<IssuePosition>(saved.position);

  const [creating, setCreating] = useState<string | null>(null);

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

  const params: ListCodeIssuesParams = {
    ...view,
    ...filters,
    ...position,
    path: project.absolutePath,
    search: search || undefined,
  };

  const query = useIssueList(params);
  const checkAgain = useCheckAgain(query, project.absolutePath);

  const { data } = query;
  const status = data?.status ?? "ready";

  const capped = search !== "" || countFilters(filters) > 0;

  const countsStale = useCountsStale(
    { ...filters, search },
    query.isPlaceholderData,
    data
  );

  if (page > 1 && isEmptyPage(query)) {
    setPosition(FIRST_PAGE);
  }

  function changeView(change: Partial<IssueView>) {
    onViewChange({ ...view, ...change });
    setPosition(FIRST_PAGE);
  }

  function changeFilter(change: Partial<IssueFilterValues>) {
    setFilters({ ...filters, ...change });
    setPosition(FIRST_PAGE);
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

  const repository = data?.repository ?? null;

  const dialog = (
    <NewIssue
      canTriage={data?.canTriage}
      key="new-issue"
      onClose={() => setCreating(null)}
      path={project.absolutePath}
      repository={creating}
    />
  );

  if (status !== "ready") {
    return (
      <PageFrame>
        {error}
        <IssueStatusBody
          busy={query.isFetching}
          ghPath={data?.ghPath}
          onCheckAgain={checkAgain}
          repository={repository}
          status={status}
        />
        {dialog}
      </PageFrame>
    );
  }

  return (
    <PageFrame
      search={
        <IssuesToolbar
          filters={filters}
          onFilter={changeFilter}
          onNew={() => setCreating(repository)}
          onSearch={changeSearch}
          path={project.absolutePath}
          ready={repository !== null}
          searchInput={searchInput}
        />
      }
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <IssueTabs
          counts={data && !countsStale ? data.counts : null}
          onChange={(state) => changeView({ state })}
          state={view.state}
        />
        <IssueSort onChange={(sort) => changeView({ sort })} sort={view.sort} />
      </div>
      {error}
      {data ? (
        <LoadedIssues
          capped={capped}
          data={data}
          loading={query.isPlaceholderData}
          onMove={setPosition}
          onPageSizeChange={(pageSize) => changeView({ pageSize })}
          page={page}
          path={project.absolutePath}
          view={view}
        />
      ) : null}
      {data || error ? null : <ListLoading />}
      {dialog}
    </PageFrame>
  );
}

function PageFrame({
  children,
  search,
}: {
  children: ReactNode;
  search?: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header
        className={cn(
          "app-shell-header justify-between gap-4 px-4 sm:px-6",
          !search && "hidden sm:flex"
        )}
      >
        <h1 className="hidden min-w-0 truncate font-semibold text-[15px] text-foreground tracking-tight sm:block">
          Issues
        </h1>
        {search}
      </header>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 sm:px-6">
        {children}
      </div>
    </div>
  );
}
