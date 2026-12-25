import { Button } from "@nakama/ui/button";
import { Spinner } from "@nakama/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@nakama/ui/tooltip";
import { GridViewIcon, ListViewIcon, Refresh01Icon } from "hugeicons-react";
import type { ReactNode } from "react";
import type { FilesViewMode } from "@/lib/files-page.shared";

function FilesViewModeToggle({
  viewMode,
  onChange,
}: {
  viewMode: FilesViewMode;
  onChange: (mode: FilesViewMode) => void;
}) {
  return (
    <div
      aria-label="View mode"
      className="flex h-9 shrink-0 items-center gap-0.5 rounded-lg border border-border/60 p-0.5"
      role="group"
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              aria-label="List view"
              aria-pressed={viewMode === "list"}
              onClick={() => onChange("list")}
              size="icon-sm"
              type="button"
              variant={viewMode === "list" ? "secondary" : "ghost"}
            >
              <ListViewIcon aria-hidden className="size-3.5" />
            </Button>
          }
        />
        <TooltipContent side="bottom" sideOffset={6}>
          List
        </TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              aria-label="Grid view"
              aria-pressed={viewMode === "grid"}
              onClick={() => onChange("grid")}
              size="icon-sm"
              type="button"
              variant={viewMode === "grid" ? "secondary" : "ghost"}
            >
              <GridViewIcon aria-hidden className="size-3.5" />
            </Button>
          }
        />
        <TooltipContent side="bottom" sideOffset={6}>
          Grid
        </TooltipContent>
      </Tooltip>
    </div>
  );
}

export function FilesToolbar({
  children,
  showViewModeToggle,
  viewMode,
  onViewModeChange,
  isFetching,
  onRefresh,
}: {
  children?: ReactNode;
  showViewModeToggle: boolean;
  viewMode: FilesViewMode;
  onViewModeChange: (mode: FilesViewMode) => void;
  isFetching: boolean;
  /** Omitted when the page header holds the refresh button. */
  onRefresh?: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="min-w-0 basis-full sm:flex-1 sm:basis-auto">
        {children}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {showViewModeToggle ? (
          <FilesViewModeToggle
            onChange={onViewModeChange}
            viewMode={viewMode}
          />
        ) : null}
        {onRefresh ? (
          <Button onClick={onRefresh} size="lg" type="button" variant="outline">
            {isFetching ? (
              <Spinner className="size-4" />
            ) : (
              <Refresh01Icon aria-hidden className="size-4" />
            )}
            Refresh
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** One Files source: toolbar, scrolling body, status bar. */
export function FilesPane({
  children,
  statusEnd,
  statusStart,
  toolbar,
}: {
  children: ReactNode;
  statusEnd: ReactNode;
  statusStart: ReactNode;
  toolbar: ReactNode;
}) {
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="shrink-0 border-border border-b px-5 py-3">{toolbar}</div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {children}
      </div>
      <footer className="flex h-8 shrink-0 items-center gap-4 border-border border-t px-5 font-mono text-[11px] text-muted-foreground">
        <div className="flex min-w-0 items-center gap-4 truncate">
          {statusStart}
        </div>
        <div className="ml-auto shrink-0">{statusEnd}</div>
      </footer>
    </section>
  );
}

export function FilesEmptyState({
  action,
  description,
  icon,
  title,
}: {
  action?: ReactNode;
  description: string;
  icon: ReactNode;
  title: string;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-10 pt-10 pb-16">
      <div className="flex max-w-[360px] flex-col items-center gap-4 text-center">
        <div className="flex size-28 items-center justify-center rounded-full [background-image:radial-gradient(var(--color-border)_1.5px,transparent_1.5px)] [background-size:10px_10px]">
          <div className="flex size-14 items-center justify-center rounded-xl border border-border bg-background text-primary shadow-sm">
            {icon}
          </div>
        </div>
        <div className="flex flex-col items-center gap-1.5">
          <h2 className="font-semibold text-[15px] tracking-tight">{title}</h2>
          <p className="text-[13px] text-muted-foreground leading-relaxed">
            {description}
          </p>
        </div>
        {action}
      </div>
    </div>
  );
}
