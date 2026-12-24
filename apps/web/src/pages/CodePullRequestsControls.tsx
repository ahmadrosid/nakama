import type { ListCodePullRequestsParams } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@nakama/ui/input-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@nakama/ui/select";
import {
  ArrowLeft01Icon,
  ArrowLeftDoubleIcon,
  ArrowRight01Icon,
  ArrowRightDoubleIcon,
  Search01Icon,
  SlidersHorizontalIcon,
  Tick02Icon,
} from "hugeicons-react";
import { type KeyboardEvent, type ReactNode, useRef, useState } from "react";

export type View = Pick<
  ListCodePullRequestsParams,
  "pageSize" | "sort" | "state"
>;

export type Filters = Required<
  Pick<ListCodePullRequestsParams, "review" | "show">
>;

const REVIEW_FILTERS = [
  { label: "Any", value: "any" },
  { label: "Approved", value: "approved" },
  { label: "Changes requested", value: "changes-requested" },
  { label: "Awaiting review", value: "awaiting" },
] as const;

const SHOW_FILTERS = [
  { label: "Everyone", value: "everyone" },
  { label: "Mine", value: "mine" },
  { label: "Reviewing", value: "reviewing" },
] as const;

const SORTS = [
  { label: "Recently updated", sort: "updated" },
  { label: "Newest", sort: "newest" },
  { label: "Oldest", sort: "oldest" },
] as const;

const PAGE_SIZES = [10, 25, 50] as const;

export function PullRequestFilters({
  active,
  filters,
  onChange,
  onClear,
}: {
  active: number;
  filters: Filters;
  onChange: (change: Partial<Filters>) => void;
  onClear: () => void;
}) {
  const reviewLabel = REVIEW_FILTERS.find(
    (option) => option.value === filters.review
  )?.label;

  const showLabel = SHOW_FILTERS.find(
    (option) => option.value === filters.show
  )?.label;

  return (
    <FilterMenu active={active} onClear={onClear}>
      <FilterSubmenu
        label="Review"
        onChange={(review) => onChange({ review })}
        options={REVIEW_FILTERS}
        value={filters.review}
        valueLabel={reviewLabel}
      />
      <FilterSubmenu
        label="Show"
        onChange={(show) => onChange({ show })}
        options={SHOW_FILTERS}
        value={filters.show}
        valueLabel={showLabel}
      />
    </FilterMenu>
  );
}

export function FilterMenu({
  active,
  children,
  onClear,
}: {
  active: number;
  children: ReactNode;
  onClear: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={active > 0 ? "Filters, applied" : undefined}
            className="relative"
            type="button"
            variant="outline"
          >
            <SlidersHorizontalIcon aria-hidden className="size-4" />
            Filters
            {active > 0 ? (
              <span
                aria-hidden
                className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-emerald-500"
              />
            ) : null}
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="min-w-56">
        {children}
        {active > 0 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={onClear}>Clear filters</DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function FilterSubmenu<T extends string>({
  label,
  note,
  onChange,
  options,
  searchLabel,
  value,
  valueLabel,
}: {
  label: string;
  note?: string;
  onChange: (value: T) => void;
  options: readonly { label: ReactNode; searchText?: string; value: T }[];
  searchLabel?: string;
  value: T;
  valueLabel: string | undefined;
}) {
  const [search, setSearch] = useState("");
  const searchField = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const text = search.trim().toLowerCase();

  const shown = text
    ? options.filter((option) =>
        (option.searchText ?? option.value).toLowerCase().includes(text)
      )
    : options;

  function onSearchKey(event: KeyboardEvent) {
    if (event.key === "Escape" || event.key === "Tab") {
      return;
    }

    // The menu jumps to an item when a letter reaches it.
    event.stopPropagation();

    const first = list.current?.querySelector<HTMLElement>(
      "[role=menuitemcheckbox]"
    );

    if (event.key === "ArrowDown") {
      event.preventDefault();
      first?.focus();
    } else if (event.key === "Enter" && text) {
      first?.click();
    }
  }

  return (
    <DropdownMenuSub
      highlightItemOnHover={!searchLabel}
      onOpenChange={(open) => {
        if (open) {
          setSearch("");
        }
      }}
      // The menu puts the focus on its first item, so take it back after that.
      onOpenChangeComplete={(open) => {
        if (open) {
          searchField.current?.focus();
        }
      }}
    >
      <DropdownMenuSubTrigger>
        <span className="flex-1">{label}</span>
        <span className="max-w-32 truncate pr-1 text-muted-foreground">
          {valueLabel}
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className={searchLabel ? "w-60" : "min-w-48"}>
        {searchLabel ? (
          <InputGroup className="mb-1">
            <InputGroupInput
              aria-label={searchLabel}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={onSearchKey}
              placeholder={searchLabel}
              ref={searchField}
              value={search}
            />
            <InputGroupAddon align="inline-end">
              <Search01Icon aria-hidden strokeWidth={1.75} />
            </InputGroupAddon>
          </InputGroup>
        ) : null}
        <div className={searchLabel && "max-h-72 overflow-y-auto"} ref={list}>
          {shown.map((option) => (
            <DropdownMenuCheckboxItem
              checked={option.value === value}
              className={searchLabel && "hover:bg-accent"}
              closeOnClick
              key={option.value}
              onCheckedChange={() => {
                if (option.value !== value) {
                  onChange(option.value);
                }
              }}
            >
              <span className="min-w-0 flex-1">{option.label}</span>
              {option.value === value ? (
                <Tick02Icon aria-hidden className="text-primary" />
              ) : null}
            </DropdownMenuCheckboxItem>
          ))}
          {shown.length === 0 ? (
            <p className="py-6 text-center text-sm">Nothing found</p>
          ) : null}
        </div>
        {note ? (
          <p className="px-1.5 py-1 text-muted-foreground text-xs">{note}</p>
        ) : null}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

export function Pager({
  hasNext,
  hasPrevious,
  loading,
  noun = "pull requests",
  onFirst,
  onLast,
  onNext,
  onPageSizeChange,
  onPrevious,
  page,
  pages,
  pageSize,
}: {
  hasNext: boolean;
  hasPrevious: boolean;
  loading: boolean;
  noun?: string;
  onFirst: () => void;
  onLast: () => void;
  onNext: () => void;
  onPageSizeChange: (pageSize: View["pageSize"]) => void;
  onPrevious: () => void;
  page: number;
  pages: number;
  pageSize: View["pageSize"];
}) {
  const atStart = loading || page <= 1;
  const atEnd = loading || page >= pages;

  return (
    <div className="mt-3 flex shrink-0 items-center justify-between gap-2">
      <Select
        onValueChange={(value) => {
          const next = PAGE_SIZES.find((size) => String(size) === value);

          if (next) {
            onPageSizeChange(next);
          }
        }}
        value={String(pageSize)}
      >
        <SelectTrigger aria-label={`${noun} per page`} className="w-18">
          <SelectValue>{String(pageSize)}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {PAGE_SIZES.map((size) => (
            <SelectItem key={size} value={String(size)}>
              {size}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <div className="flex items-center gap-2">
        <Button
          aria-label="First page"
          disabled={atStart}
          onClick={onFirst}
          size="icon-sm"
          title="First page"
          type="button"
          variant="outline"
        >
          <ArrowLeftDoubleIcon aria-hidden className="size-4" />
        </Button>
        <Button
          aria-label="Previous page"
          disabled={atStart || !hasPrevious}
          onClick={onPrevious}
          size="icon-sm"
          title="Previous page"
          type="button"
          variant="outline"
        >
          <ArrowLeft01Icon aria-hidden className="size-4" />
        </Button>
        <span className="text-muted-foreground text-13 tabular-nums">
          Page {page} of {pages}
        </span>
        <Button
          aria-label="Next page"
          disabled={atEnd || !hasNext}
          onClick={onNext}
          size="icon-sm"
          title="Next page"
          type="button"
          variant="outline"
        >
          <ArrowRight01Icon aria-hidden className="size-4" />
        </Button>
        <Button
          aria-label="Last page"
          disabled={atEnd}
          onClick={onLast}
          size="icon-sm"
          title="Last page"
          type="button"
          variant="outline"
        >
          <ArrowRightDoubleIcon aria-hidden className="size-4" />
        </Button>
      </div>
    </div>
  );
}

export function SortSelect({
  onChange,
  sort,
}: {
  onChange: (sort: View["sort"]) => void;
  sort: View["sort"];
}) {
  return (
    <Select
      onValueChange={(value) => {
        const next = SORTS.find((option) => option.sort === value);

        if (next) {
          onChange(next.sort);
        }
      }}
      value={sort}
    >
      <SelectTrigger aria-label="Sort pull requests" className="w-44">
        <SelectValue>
          {SORTS.find((option) => option.sort === sort)?.label}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {SORTS.map((option) => (
          <SelectItem key={option.sort} value={option.sort}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
