import type {
  MarketplaceListing,
  MarketplaceListingKind,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { Input } from "@nakama/ui/input";
import { cn } from "@nakama/ui/utils";
import {
  ArrowRight01Icon,
  CheckmarkBadge01Icon,
  Search01Icon,
} from "hugeicons-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { IntegrationsTabs } from "@/components/IntegrationsTabs";
import {
  MOODSTONE_COLORS,
  moodstoneIndexes,
  moodstoneSvg,
} from "@/components/moodstone";
import { useAuth } from "@/context/use-auth";
import { useMarketplaceListings } from "@/hooks/use-marketplace";
import { formatError } from "@/lib/client";
import { canInstallListing, marketplaceListingPath } from "@/lib/navigation";

const FEATURED_COUNT = 3;

const SHELF_SIZE = 4;

/** The plugin's own logo. Without one, the slug picks a Moodstone face. */
function ListingAvatar({
  className,
  listing,
}: {
  className?: string;
  listing: MarketplaceListing;
}) {
  const { hasLogo, slug, version } = listing;
  const [failedLogo, setFailedLogo] = useState<string | null>(null);

  const logo = hasLogo
    ? `/v1/marketplace/listings/${encodeURIComponent(slug)}/logo?version=${encodeURIComponent(version)}`
    : null;

  const src = useMemo(() => {
    const { avatarIndex, colorIndex } = moodstoneIndexes(slug);

    return `data:image/svg+xml,${encodeURIComponent(moodstoneSvg(avatarIndex, colorIndex))}`;
  }, [slug]);

  if (logo && logo !== failedLogo) {
    return (
      <img
        alt=""
        className={cn("shrink-0 rounded-[20%] object-contain", className)}
        loading="lazy"
        onError={() => setFailedLogo(logo)}
        src={logo}
      />
    );
  }

  return (
    <img alt="" className={cn("shrink-0 rounded-full", className)} src={src} />
  );
}

/** The listing's avatar on a soft fill; a face gets one of its own color. */
export function ListingPanel({
  avatarClassName,
  className,
  listing,
}: {
  avatarClassName: string;
  className: string;
  listing: MarketplaceListing;
}) {
  const { colorIndex } = moodstoneIndexes(listing.slug);

  return (
    <span
      className={cn("flex items-center justify-center bg-muted", className)}
      style={
        listing.hasLogo
          ? undefined
          : {
              backgroundColor: `color-mix(in oklab, ${MOODSTONE_COLORS[colorIndex]?.lit} 16%, var(--background))`,
            }
      }
    >
      <ListingAvatar className={avatarClassName} listing={listing} />
    </span>
  );
}

function categoryOf(listing: MarketplaceListing): string {
  return listing.category || "Other";
}

/** Not a button: the whole row opens the listing, where Add installs it. */
function AddPill() {
  return (
    <span
      className="inline-flex h-8 shrink-0 items-center rounded-full border px-3.5 font-medium text-[13px] group-hover:bg-muted"
      data-marketplace-add
    >
      Add
    </span>
  );
}

/** Who published the listing, marked when that is the Nakama team. */
export function ListingPublisher({
  className,
  listing,
}: {
  className?: string;
  listing: MarketplaceListing;
}) {
  return (
    <span className={cn("flex min-w-0 items-center gap-1.5", className)}>
      <span className="truncate">{listing.publisherName}</span>
      {listing.official ? (
        <span
          className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-1.5 py-0.5 font-medium text-[11px] text-foreground leading-none"
          data-marketplace-official
        >
          <CheckmarkBadge01Icon aria-hidden="true" className="size-3" />
          Official
        </span>
      ) : null}
    </span>
  );
}

/** How a row or card opens its listing: `listSearch` is the list's filters. */
interface ListingLinkProps {
  listing: MarketplaceListing;
  listSearch: string;
  showAdd: boolean;
}

export function ListingRow({ listing, listSearch, showAdd }: ListingLinkProps) {
  return (
    <li>
      <Link
        className="group flex items-start gap-4 rounded-xl focus-visible:outline-2 focus-visible:outline-ring"
        to={marketplaceListingPath(listing.slug, listSearch)}
      >
        <ListingAvatar className="size-10" listing={listing} />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="truncate font-medium text-sm">{listing.name}</span>
          <ListingPublisher
            className="text-[13px] text-muted-foreground"
            listing={listing}
          />
          <span className="line-clamp-2 pt-1 text-muted-foreground text-sm leading-relaxed">
            {listing.summary}
          </span>
        </span>
        {showAdd ? <AddPill /> : null}
      </Link>
    </li>
  );
}

function FeaturedCard({ listing, listSearch, showAdd }: ListingLinkProps) {
  return (
    <li>
      <Link
        className="group flex h-full flex-col gap-3 rounded-2xl border p-2 pb-3 hover:border-foreground/30 focus-visible:outline-2 focus-visible:outline-ring"
        to={marketplaceListingPath(listing.slug, listSearch)}
      >
        <ListingPanel
          avatarClassName="size-14"
          className="h-36 rounded-xl"
          listing={listing}
        />
        <span className="flex items-center justify-between gap-2 px-2">
          <span className="flex min-w-0 flex-col gap-1">
            <span className="truncate font-medium text-sm">{listing.name}</span>
            <ListingPublisher
              className="text-muted-foreground text-xs"
              listing={listing}
            />
          </span>
          {showAdd ? <AddPill /> : null}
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
    const items = byCategory.get(category);

    if (items) {
      items.push(listing);
    } else {
      byCategory.set(category, [listing]);
    }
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

/** A copy of the params with one value set, or removed when `value` is null. */
function withParam(
  current: URLSearchParams,
  name: string,
  value: string | null
): URLSearchParams {
  const next = new URLSearchParams(current);

  if (value) {
    next.set(name, value);
  } else {
    next.delete(name);
  }

  return next;
}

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
  listSearch,
  onViewAll,
  shelf,
  showAdd,
}: {
  listSearch: string;
  onViewAll?: () => void;
  shelf: Shelf;
  showAdd: boolean;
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
          <ListingRow
            key={listing.slug}
            listing={listing}
            listSearch={listSearch}
            showAdd={showAdd}
          />
        ))}
      </ul>
    </section>
  );
}

/** Agents and plugins other Nakama users have shared, reviewed before listing. */
export function MarketplacePage() {
  const { activeOrg, user } = useAuth();
  const { search: listSearch } = useLocation();
  // Kind, search and category live in the URL, so Back from a listing keeps them.
  const [params, setParams] = useSearchParams();

  const kind: MarketplaceListingKind =
    params.get("kind") === "plugin" ? "plugin" : "agent";

  const query = params.get("q") ?? "";
  const [search, setSearch] = useState(query);

  const setParam = (name: string, value: string | null) =>
    setParams((current) => withParam(current, name, value), { replace: true });

  useEffect(() => {
    const timer = setTimeout(() => {
      const trimmed = search.trim();

      if (trimmed !== (params.get("q") ?? "")) {
        setParams((current) => withParam(current, "q", trimmed || null), {
          replace: true,
        });
      }
    }, 300);

    return () => clearTimeout(timer);
  }, [params, search, setParams]);

  const results = useMarketplaceListings(kind, query);
  const listings = results.data?.listings ?? [];
  const noun = kind === "agent" ? "agents" : "plugins";

  const shelves = useMemo(
    () => shelvesOf(results.data?.listings ?? []),
    [results.data]
  );

  const status = statusText(noun, query, results, listings.length);

  const showAdd = canInstallListing(kind, {
    isPlatformAdmin: user?.isPlatformAdmin === true,
    orgRole: activeOrg?.role,
    permissions: activeOrg?.permissions,
  });

  // A category the current results do not hold falls back to All, never to an empty page.
  const wanted = params.get("category");

  const category = shelves.some((shelf) => shelf.category === wanted)
    ? wanted
    : null;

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
    setParams(
      (current) =>
        withParam(
          withParam(current, "category", null),
          "kind",
          kind === "agent" ? "plugin" : null
        ),
      { replace: true }
    );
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
          onSelect={(item) => setParam("category", item)}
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
          <ul className="grid gap-4 sm:grid-cols-3" data-marketplace-featured>
            {featured.map((listing) => (
              <FeaturedCard
                key={listing.slug}
                listing={listing}
                listSearch={listSearch}
                showAdd={showAdd}
              />
            ))}
          </ul>
        </section>
      ) : null}

      {shown.map((shelf) => (
        <CategoryShelf
          key={shelf.category}
          listSearch={listSearch}
          onViewAll={
            category ? undefined : () => setParam("category", shelf.category)
          }
          shelf={shelf}
          showAdd={showAdd}
        />
      ))}
    </div>
  );
}
