import type {
  MarketplaceListing,
  MarketplaceListingKind,
} from "@nakama/core/contract";
import { Input } from "@nakama/ui/input";
import { cn } from "@nakama/ui/utils";
import { Search01Icon } from "hugeicons-react";
import { useEffect, useState } from "react";
import { useAuth } from "@/context/use-auth";
import { useMarketplaceListings } from "@/hooks/use-marketplace";
import { formatError } from "@/lib/client";
import { canManagePluginReleases } from "@/lib/navigation";
import { MarketplaceInstallDialog } from "@/pages/marketplace/marketplace-install-dialog";

const KINDS: readonly { id: MarketplaceListingKind; label: string }[] = [
  { id: "agent", label: "Agents" },
  { id: "plugin", label: "Plugins" },
];

function ListingCard({
  listing,
  onOpen,
}: {
  listing: MarketplaceListing;
  onOpen: () => void;
}) {
  return (
    <li>
      <button
        className="flex h-full w-full flex-col gap-2 rounded-lg border bg-card p-4 text-left hover:border-foreground/30 focus-visible:outline-2 focus-visible:outline-ring"
        onClick={onOpen}
        type="button"
      >
        <span className="flex w-full items-baseline justify-between gap-3">
          <span className="min-w-0 truncate font-medium">{listing.name}</span>
          {listing.category ? (
            <span className="shrink-0 text-muted-foreground text-xs">
              {listing.category}
            </span>
          ) : null}
        </span>
        <span className="line-clamp-2 text-muted-foreground text-sm">
          {listing.summary}
        </span>
        <span className="mt-auto flex w-full justify-between gap-3 pt-1 text-muted-foreground text-xs">
          <span className="min-w-0 truncate">By {listing.publisherName}</span>
          <span className="shrink-0">
            {listing.installCount.toLocaleString()}{" "}
            {listing.installCount === 1 ? "install" : "installs"}
          </span>
        </span>
      </button>
    </li>
  );
}

/** Agents and plugins other Nakama users have shared, reviewed before listing. */
export function MarketplacePage() {
  const { activeOrg, user } = useAuth();
  const orgId = activeOrg?.id ?? "";
  const [kind, setKind] = useState<MarketplaceListingKind>("agent");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<MarketplaceListing | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 300);

    return () => clearTimeout(timer);
  }, [search]);

  const results = useMarketplaceListings(kind, query);
  const listings = results.data?.listings ?? [];
  const noun = kind === "agent" ? "agents" : "plugins";

  let status: string | null = null;

  if (results.isPending) {
    status = `Loading ${noun}…`;
  } else if (!results.error && listings.length === 0) {
    status = query
      ? `No ${noun} match “${query}”.`
      : `No ${noun} have been published yet.`;
  }

  return (
    <div className="mx-auto min-w-0 max-w-4xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="font-semibold text-xl">Marketplace</h1>
          <p className="text-muted-foreground text-sm">
            Agents and plugins shared by other Nakama users. Free to install.
          </p>
        </div>
        {results.data ? (
          <a
            className="text-sm underline underline-offset-4"
            href={results.data.submitUrl}
            rel="noreferrer"
            target="_blank"
          >
            Publish yours
          </a>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-0 flex-1 basis-64">
          <Search01Icon
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            aria-label={`Search ${noun}`}
            className="pl-9"
            onChange={(event) => setSearch(event.target.value)}
            placeholder={`Search ${noun}`}
            type="search"
            value={search}
          />
        </div>
        <div
          aria-label="Kind"
          className="flex rounded-lg bg-muted p-0.5"
          role="tablist"
        >
          {KINDS.map((item) => (
            <button
              aria-selected={kind === item.id}
              className={cn(
                "rounded-md px-3 py-1.5 text-sm",
                kind === item.id
                  ? "bg-background font-medium text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              )}
              key={item.id}
              onClick={() => setKind(item.id)}
              role="tab"
              type="button"
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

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

      {listings.length > 0 ? (
        <ul className="grid min-w-0 gap-3 sm:grid-cols-2">
          {listings.map((listing) => (
            <ListingCard
              key={listing.slug}
              listing={listing}
              onOpen={() => setOpen(listing)}
            />
          ))}
        </ul>
      ) : null}

      {open ? (
        <MarketplaceInstallDialog
          canInstallPlugins={canManagePluginReleases(
            user?.isPlatformAdmin === true
          )}
          key={open.slug}
          listing={open}
          onClose={() => setOpen(null)}
          orgId={orgId}
        />
      ) : null}
    </div>
  );
}
