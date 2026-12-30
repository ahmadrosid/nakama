import type {
  MarketplaceListing,
  ProfilePackSkippedItem,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { toast } from "@nakama/ui/toast";
import { ArrowLeft01Icon, Copy01Icon } from "hugeicons-react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { useAuth } from "@/context/use-auth";
import {
  useInstallMarketplaceListing,
  useMarketplaceInstallPreview,
  useMarketplaceListing,
  useMarketplaceListings,
} from "@/hooks/use-marketplace";
import { formatError } from "@/lib/client";
import {
  canInstallListing,
  marketplaceListingPath,
  PAGE_PATHS,
  profilePath,
} from "@/lib/navigation";
import {
  ListingPanel,
  ListingPublisher,
  ListingRow,
} from "@/pages/MarketplacePage";

const MORE_COUNT = 2;

/** What happens on install, in a sentence. */
function installNote(listing: MarketplaceListing, blocked: boolean): string {
  if (listing.kind === "agent") {
    return blocked
      ? "Only members of this workspace can install an agent into it."
      : "The agent is added to your agents. It never includes the publisher's memory or custom tool code.";
  }

  return blocked
    ? "Only a platform admin can install a plugin. Ask your admin to install it."
    : "The plugin is added turned off. Turn it on from Plugins when you are ready.";
}

/** The parts the listing comes with, one row per kind, empty kinds left out. */
function contentsOf(listing: MarketplaceListing) {
  const { agent, plugin } = listing;

  const rows = agent
    ? [
        { label: "Skills", names: agent.skillNames },
        { label: "Tools", names: agent.toolNames },
        { label: "MCP servers", names: agent.mcpServerNames },
        { label: "Connectors", names: agent.composioToolkitSlugs },
      ]
    : [
        {
          label: "npm package",
          names: plugin ? [`${plugin.packageName}@${plugin.version}`] : [],
        },
      ];

  return rows.filter((row) => row.names.length > 0);
}

function detailsOf(listing: MarketplaceListing) {
  const rows = [
    { label: "Model", value: listing.agent?.model },
    { label: "Version", value: listing.version },
    {
      label: "Updated",
      value: new Date(listing.updatedAt).toLocaleDateString(undefined, {
        dateStyle: "medium",
      }),
    },
    { label: "Installs", value: listing.installCount.toLocaleString() },
    { label: "Category", value: listing.category },
    { label: "Needs Nakama", value: listing.plugin?.minNakamaVersion },
  ];

  return rows.filter((row): row is { label: string; value: string } =>
    Boolean(row.value)
  );
}

function Skipped({ items }: { items: ProfilePackSkippedItem[] }) {
  if (items.length === 0) {
    return null;
  }

  return (
    <section className="space-y-3">
      <h2 className="font-medium text-base">
        Not in this workspace, so the agent starts without them
      </h2>
      <ul className="space-y-2" data-marketplace-skipped>
        {items.map((item) => (
          <li
            className="rounded-lg bg-amber-500/10 px-3 py-2 text-amber-700 text-sm dark:text-amber-400"
            key={item.path}
          >
            {item.reason}
          </li>
        ))}
      </ul>
    </section>
  );
}

function CopyLinkButton({ slug }: { slug: string }) {
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(
        `${window.location.origin}${marketplaceListingPath(slug)}`
      );
      toast("Link copied.");
    } catch {
      toast("The link could not be copied.");
    }
  }

  return (
    <Button
      aria-label="Copy link"
      className="rounded-full"
      onClick={() => void copyLink()}
      size="icon-lg"
      type="button"
      variant="outline"
    >
      <Copy01Icon aria-hidden="true" />
    </Button>
  );
}

function Contents({ listing }: { listing: MarketplaceListing }) {
  const contents = contentsOf(listing);

  if (contents.length === 0) {
    return null;
  }

  return (
    <section className="space-y-3">
      <h2 className="font-medium text-base">What it comes with</h2>
      <dl className="divide-y rounded-xl border">
        {contents.map((row) => (
          <div
            className="grid grid-cols-[8rem_minmax(0,1fr)] gap-3 px-4 py-3"
            key={row.label}
          >
            <dt className="text-[13px] text-muted-foreground">{row.label}</dt>
            <dd className="break-words font-mono text-[13px]">
              {row.names.join(", ")}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Details({
  blocked,
  listing,
}: {
  blocked: boolean;
  listing: MarketplaceListing;
}) {
  return (
    <aside className="space-y-4">
      <dl className="space-y-3 rounded-xl border p-4">
        {detailsOf(listing).map((row) => (
          <div
            className="flex items-baseline justify-between gap-3"
            key={row.label}
          >
            <dt className="text-[13px] text-muted-foreground">{row.label}</dt>
            <dd className="min-w-0 truncate text-[13px] tabular-nums">
              {row.value}
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-[13px] text-muted-foreground leading-relaxed">
        {installNote(listing, blocked)}
      </p>
    </aside>
  );
}

function MoreInCategory({
  listing,
  listSearch,
  showAdd,
}: {
  listSearch: string;
  listing: MarketplaceListing;
  showAdd: boolean;
}) {
  const sameKind = useMarketplaceListings(listing.kind, "");

  const more = (sameKind.data?.listings ?? [])
    .filter(
      (item) => item.slug !== listing.slug && item.category === listing.category
    )
    .slice(0, MORE_COUNT);

  // A listing with no category has no shelf to point at.
  if (!listing.category || more.length === 0) {
    return null;
  }

  return (
    <section className="space-y-4 border-t pt-7">
      <h2 className="font-medium text-base">More in {listing.category}</h2>
      <ul className="grid gap-x-10 gap-y-6 sm:grid-cols-2">
        {more.map((item) => (
          <ListingRow
            key={item.slug}
            listing={item}
            listSearch={listSearch}
            showAdd={showAdd}
          />
        ))}
      </ul>
    </section>
  );
}

function addLabel(listing: MarketplaceListing, pending: boolean): string {
  if (pending) {
    return "Installing…";
  }

  return listing.kind === "agent" ? "Add agent" : "Add plugin";
}

/** A preview with no pin cannot be installed, so say so instead of a dead button. */
const NO_PIN_ERROR = new Error(
  "This listing has no reviewed version, so it cannot be installed."
);

function ListingDetail({
  fetched,
  listSearch,
}: {
  fetched: MarketplaceListing;
  listSearch: string;
}) {
  const { activeOrg, user } = useAuth();
  const orgId = activeOrg?.id ?? "";
  const navigate = useNavigate();

  const blocked = !canInstallListing(fetched.kind, {
    isPlatformAdmin: user?.isPlatformAdmin === true,
    orgRole: activeOrg?.role,
    permissions: activeOrg?.permissions,
  });

  const preview = useMarketplaceInstallPreview(orgId, fetched.slug, !blocked);
  const install = useInstallMarketplaceListing(orgId);
  // Show the version that Add installs: the preview's, once it has loaded.
  const listing = preview.data?.listing ?? fetched;

  // The install is refused if the listing moved on since the preview.
  const expectedPin =
    preview.data?.listing.agent?.packSha256 ??
    preview.data?.listing.plugin?.integrity;

  const missingPin = preview.data && !expectedPin ? NO_PIN_ERROR : null;
  const error = install.error ?? preview.error ?? missingPin;

  async function handleInstall() {
    if (!expectedPin) {
      return;
    }

    try {
      const installed = await install.mutateAsync({
        expectedPin,
        slug: listing.slug,
      });

      if (installed.kind === "agent" && installed.profileId) {
        toast(`${listing.name} is installed.`);
        navigate(profilePath(installed.profileId));
      } else {
        toast(`${listing.name} is installed. Turn it on to use it.`);
        navigate(PAGE_PATHS["plugin-management"]);
      }
    } catch {
      // The page shows install.error.
    }
  }

  return (
    <div className="space-y-7">
      <ListingPanel
        avatarClassName="size-20"
        className="h-40 rounded-2xl"
        slug={listing.slug}
      />

      <header className="flex flex-wrap items-start justify-between gap-6">
        <div className="min-w-0 space-y-2">
          <h1 className="font-semibold text-2xl tracking-tight">
            {listing.name}
          </h1>
          <p className="text-muted-foreground">{listing.summary}</p>
          <p className="flex flex-wrap items-center gap-x-2 text-[13px] text-muted-foreground">
            <ListingPublisher className="text-foreground" listing={listing} />
            {listing.category ? <span>· {listing.category}</span> : null}
            <span>
              · {listing.installCount.toLocaleString()}{" "}
              {listing.installCount === 1 ? "install" : "installs"}
            </span>
          </p>
        </div>
        <div className="flex items-center gap-2">
          <CopyLinkButton slug={listing.slug} />
          {blocked ? null : (
            <Button
              className="h-9 rounded-full bg-foreground px-5 text-background hover:bg-foreground/85"
              disabled={install.isPending || !expectedPin}
              onClick={() => void handleInstall()}
              type="button"
            >
              {addLabel(listing, install.isPending)}
            </Button>
          )}
        </div>
      </header>

      {error ? (
        <p
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive text-sm"
          role="alert"
        >
          {formatError(error)}
        </p>
      ) : null}

      <div className="grid gap-10 border-t pt-7 md:grid-cols-[minmax(0,1fr)_16rem]">
        <div className="min-w-0 space-y-8">
          {listing.description ? (
            <section className="space-y-3">
              <h2 className="font-medium text-base">About</h2>
              <p className="whitespace-pre-wrap text-sm leading-relaxed">
                {listing.description}
              </p>
            </section>
          ) : null}
          <Contents listing={listing} />
          <Skipped items={preview.data?.skippedAssignments ?? []} />
        </div>
        <Details blocked={blocked} listing={listing} />
      </div>

      <MoreInCategory
        listing={listing}
        listSearch={listSearch}
        showAdd={!blocked}
      />
    </div>
  );
}

/**
 * One listing, and the place to install it. An agent is checked against this
 * workspace first, so the person sees what it will lack before installing.
 */
export function MarketplaceListingPage() {
  const { slug = "" } = useParams();
  // The list's filters ride along in the URL, so Back returns to the same list.
  const { search: listSearch } = useLocation();
  const result = useMarketplaceListing(slug);

  return (
    <div className="mx-auto min-w-0 max-w-4xl space-y-6">
      <Link
        className="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground"
        to={`${PAGE_PATHS.marketplace}${listSearch}`}
      >
        <ArrowLeft01Icon aria-hidden="true" className="size-4" />
        Marketplace
      </Link>

      {result.isPending ? (
        <p className="py-10 text-center text-muted-foreground text-sm">
          Loading…
        </p>
      ) : null}

      {result.error ? (
        <p
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive text-sm"
          role="alert"
        >
          {formatError(result.error)}
        </p>
      ) : null}

      {result.data ? (
        <ListingDetail
          fetched={result.data.listing}
          key={result.data.listing.slug}
          listSearch={listSearch}
        />
      ) : null}
    </div>
  );
}
