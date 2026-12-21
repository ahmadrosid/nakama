import type {
  MarketplaceListing,
  MarketplaceListingKind,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { Input } from "@nakama/ui/input";
import { cn } from "@nakama/ui/utils";
import { ArrowRight01Icon, Search01Icon } from "hugeicons-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { IntegrationsTabs } from "@/components/IntegrationsTabs";
import {
  MOODSTONE_COLORS,
  moodstoneIndexes,
  moodstoneSvg,
} from "@/components/moodstone";
import { useMarketplaceListings } from "@/hooks/use-marketplace";
import { formatError } from "@/lib/client";
import { marketplaceListingPath } from "@/lib/navigation";

const FEATURED_COUNT = 3;

const SHELF_SIZE = 4;

/** A listing has no avatar of its own, so its slug picks a Moodstone face. */
function ListingAvatar({
  className,
  slug,
}: {
  className?: string;
  slug: string;
}) {
  const { avatarIndex, colorIndex } = moodstoneIndexes(slug);

  return (
    <img
      alt=""
      className={cn("shrink-0 rounded-full", className)}
      src={`data:image/svg+xml,${encodeURIComponent(moodstoneSvg(avatarIndex, colorIndex))}`}
    />
  );
}

/** The listing's avatar on a soft fill of its own color. */
export function ListingPanel({
  avatarClassName,
  className,
  slug,
}: {
  avatarClassName: string;
  className: string;
  slug: string;
}) {
  const { colorIndex } = moodstoneIndexes(slug);

  return (
    <span
      className={cn("flex items-center justify-center", className)}
      style={{
        backgroundColor: `color-mix(in oklab, ${MOODSTONE_COLORS[colorIndex]?.lit} 16%, var(--background))`,
      }}
    >
      <ListingAvatar className={avatarClassName} slug={slug} />
    </span>
  );
}

function categoryOf(listing: MarketplaceListing): string {
  return listing.category || "Other";
}

/** Not a button: the whole row opens the listing, where Add installs it. */
function AddPill() {
  return (
    <span className="inline-flex h-8 shrink-0 items-center rounded-full border px-3.5 font-medium text-[13px] group-hover:bg-muted">
      Add
    </span>
  );
}

export function ListingRow({ listing }: { listing: MarketplaceListing }) {
  return (
    <li>
      <Link
        className="group flex items-start gap-4 rounded-xl focus-visible:outline-2 focus-visible:outline-ring"
        to={marketplaceListingPath(listing.slug)}
      >
        <ListingAvatar className="size-10" slug={listing.slug} />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="truncate font-medium text-sm">{listing.name}</span>
          <span className="truncate text-[13px] text-muted-foreground">
            {listing.publisherName}
          </span>
          <span className="line-clamp-2 pt-1 text-muted-foreground text-sm leading-relaxed">
            {listing.summary}
          </span>
        </span>
        <AddPill />
      </Link>
    </li>
  );
}

function FeaturedCard({ listing }: { listing: MarketplaceListing }) {
  return (
    <li>
      <Link
        className="group flex h-full flex-col gap-3 rounded-2xl border p-2 pb-3 hover:border-foreground/30 focus-visible:outline-2 focus-visible:outline-ring"
        to={marketplaceListingPath(listing.slug)}
      >
        <ListingPanel
          avatarClassName="size-14"
          className="h-36 rounded-xl"
          slug={listing.slug}
        />
        <span className="flex items-center justify-between gap-2 px-2">
          <span className="flex min-w-0 flex-col gap-1">
            <span className="truncate font-medium text-sm">{listing.name}</span>
            <span className="truncate text-muted-foreground text-xs">
              {listing.publisherName}
            </span>
          </span>
          <AddPill />
        </span>
      </Link>
    </li>
  );
}

/** Categories with the most listings first, each in install order. */
function shelvesOf(listings: MarketplaceListing[]) {
  const byCategory = new Map<string, MarketplaceListing[]>();

  for (const listing of listings) {
    const category = categoryOf(listing);
    byCategory.set(category, [...(byCategory.get(category) ?? []), listing]);
  }

  return [...byCategory]
    .map(([category, items]) => ({
      category,
      items: items.toSorted((a, b) => b.installCount - a.installCount),
    }))
    .toSorted(
      (a, b) =>
        b.items.length - a.items.length || a.category.localeCompare(b.category)
    );
}

type Shelf = ReturnType<typeof shelvesOf>[number];

function statusText(
  noun: string,
  query: string,
  results: { error: unknown; isPending: boolean },
  count: number
): string | null {
  if (results.isPending) {
    return `Loading ${noun}…`;
  }

  if (results.error || count > 0) {
    return null;
  }

  return query
    ? `No ${noun} match “${query}”.`
    : `No ${noun} have been published yet.`;
}

function MarketplaceHeader({
  kind,
  onSwitchKind,
  submitUrl,
}: {
  kind: MarketplaceListingKind;
  onSwitchKind: () => void;
  submitUrl: string | undefined;
}) {
  return (
    <header className="flex flex-wrap items-center gap-4">
      <span className="flex size-14 shrink-0 items-center justify-center rounded-2xl bg-muted">
        <img alt="" className="size-7 dark:invert" src="/nakama-mark.svg" />
      </span>
      <h1 className="min-w-0 flex-1 font-semibold text-2xl tracking-tight">
        Marketplace
      </h1>
      <div className="flex items-center gap-2">
        <Button
          className="h-9 rounded-full px-4"
          onClick={onSwitchKind}
          type="button"
          variant="outline"
        >
          {kind === "agent" ? "Browse plugins" : "Browse agents"}
        </Button>
        {submitUrl ? (
          <a
            className="inline-flex h-9 items-center rounded-full bg-foreground px-4 font-medium text-background text-sm hover:bg-foreground/85"
            href={submitUrl}
            rel="noreferrer"
            target="_blank"
          >
            Publish yours
          </a>
        ) : null}
      </div>
    </header>
  );
}

function CategoryPills({
  categories,
  onSelect,
  selected,
}: {
  categories: string[];
  onSelect: (category: string | null) => void;
  selected: string | null;
}) {
  return (
    <div aria-label="Category" className="flex flex-wrap gap-1">
      {[null, ...categories].map((item) => (
        <button
          aria-pressed={selected === item}
          className={cn(
            "h-8 rounded-full px-3.5 text-[13px]",
            selected === item
              ? "bg-muted font-medium text-foreground"
              : "text-muted-foreground hover:text-foreground"
          )}
          key={item ?? "all"}
          onClick={() => onSelect(item)}
          type="button"
        >
          {item ?? "All"}
        </button>
      ))}
    </div>
  );
}

/** One category; `onViewAll` is left out when the shelf already shows it all. */
function CategoryShelf({
  onViewAll,
  shelf,
}: {
  onViewAll?: () => void;
  shelf: Shelf;
}) {
  const items = onViewAll ? shelf.items.slice(0, SHELF_SIZE) : shelf.items;

  return (
    <section className="space-y-4">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="flex items-baseline gap-2 font-medium text-base">
          {shelf.category}
          <span className="text-muted-foreground text-sm tabular-nums">
            {shelf.items.length}
          </span>
        </h2>
        {onViewAll && shelf.items.length > SHELF_SIZE ? (
          <button
            className="flex items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground"
            onClick={onViewAll}
            type="button"
          >
            View all
            <ArrowRight01Icon aria-hidden="true" className="size-3.5" />
          </button>
        ) : null}
      </div>
      <ul className="grid gap-x-10 gap-y-6 sm:grid-cols-2">
        {items.map((listing) => (
          <ListingRow key={listing.slug} listing={listing} />
        ))}
      </ul>
    </section>
  );
}

/** Agents and plugins other Nakama users have shared, reviewed before listing. */
export function MarketplacePage() {
  const [kind, setKind] = useState<MarketplaceListingKind>("agent");
  const [category, setCategory] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 300);

    return () => clearTimeout(timer);
  }, [search]);

  const results = useMarketplaceListings(kind, query);
  const listings = results.data?.listings ?? [];
  const noun = kind === "agent" ? "agents" : "plugins";
  const shelves = shelvesOf(listings);
  const status = statusText(noun, query, results, listings.length);

  const shown = category
    ? shelves.filter((shelf) => shelf.category === category)
    : shelves;

  const featured =
    query || category
      ? []
      : listings
          .toSorted((a, b) => b.installCount - a.installCount)
          .slice(0, FEATURED_COUNT);

  function switchKind() {
    setKind(kind === "agent" ? "plugin" : "agent");
    setCategory(null);
  }

  return (
    <div className="mx-auto min-w-0 max-w-4xl space-y-8">
      <IntegrationsTabs>
        <div className="relative">
          <Search01Icon
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            aria-label={`Search ${noun}`}
            className="rounded-full pl-10"
            onChange={(event) => setSearch(event.target.value)}
            placeholder={`Search ${noun} or makers`}
            type="search"
            value={search}
          />
        </div>
      </IntegrationsTabs>

      <MarketplaceHeader
        kind={kind}
        onSwitchKind={switchKind}
        submitUrl={results.data?.submitUrl}
      />

      {shelves.length > 1 ? (
        <CategoryPills
          categories={shelves.map((shelf) => shelf.category)}
          onSelect={setCategory}
          selected={category}
        />
      ) : null}

      {results.error ? (
        <p
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive text-sm"
          role="alert"
        >
          {formatError(results.error)}
        </p>
      ) : null}

      {status ? (
        <p className="py-10 text-center text-muted-foreground text-sm">
          {status}
        </p>
      ) : null}

      {featured.length > 0 ? (
        <section className="space-y-4">
          <h2 className="font-medium text-base">Most installed</h2>
          <ul className="grid gap-4 sm:grid-cols-3">
            {featured.map((listing) => (
              <FeaturedCard key={listing.slug} listing={listing} />
            ))}
          </ul>
        </section>
      ) : null}

      {shown.map((shelf) => (
        <CategoryShelf
          key={shelf.category}
          onViewAll={category ? undefined : () => setCategory(shelf.category)}
          shelf={shelf}
        />
      ))}
    </div>
  );
}
