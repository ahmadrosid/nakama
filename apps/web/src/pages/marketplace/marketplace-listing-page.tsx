import type {
  MarketplaceListing,
  ProfilePackSkippedItem,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { toast } from "@nakama/ui/toast";
import {
  ArrowLeft01Icon,
  Copy01Icon,
  MoreHorizontalIcon,
} from "hugeicons-react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useAuth } from "@/context/use-auth";
import {
  useInstallMarketplaceListing,
  useMarketplaceInstallPreview,
  useMarketplaceListing,
  useMarketplaceListings,
} from "@/hooks/use-marketplace";
import { formatError } from "@/lib/client";
import {
  canAccessIntegrationsPage,
  canManagePluginReleases,
  marketplaceListingPath,
  PAGE_PATHS,
  profilePath,
} from "@/lib/navigation";
import { ListingPanel, ListingRow } from "@/pages/MarketplacePage";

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

function MoreActions({ slug }: { slug: string }) {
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
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label="More actions"
            className="rounded-full"
            size="icon-lg"
            variant="outline"
          />
        }
      >
        <MoreHorizontalIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuItem onClick={() => void copyLink()}>
          <Copy01Icon aria-hidden="true" />
          Copy link
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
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

function MoreInCategory({ listing }: { listing: MarketplaceListing }) {
  const sameKind = useMarketplaceListings(listing.kind, "");

  const more = (sameKind.data?.listings ?? [])
    .filter(
      (item) => item.slug !== listing.slug && item.category === listing.category
    )
    .slice(0, MORE_COUNT);

  if (more.length === 0) {
    return null;
  }

  return (
    <section className="space-y-4 border-t pt-7">
      <h2 className="font-medium text-base">More in {listing.category}</h2>
      <ul className="grid gap-x-10 gap-y-6 sm:grid-cols-2">
        {more.map((item) => (
          <ListingRow key={item.slug} listing={item} />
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

function ListingDetail({ listing }: { listing: MarketplaceListing }) {
  const { activeOrg, user } = useAuth();
  const orgId = activeOrg?.id ?? "";
  const navigate = useNavigate();

  const blocked =
    listing.kind === "plugin"
      ? !canManagePluginReleases(user?.isPlatformAdmin === true)
      : !canAccessIntegrationsPage(activeOrg?.role);

  const preview = useMarketplaceInstallPreview(orgId, listing.slug, !blocked);
  const install = useInstallMarketplaceListing(orgId);
  const error = install.error ?? preview.error;

  async function handleInstall() {
    const previewed = preview.data?.listing;

    // The install is refused if the listing moved on since the preview.
    const expectedPin =
      previewed?.agent?.packSha256 ?? previewed?.plugin?.integrity;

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
          <p className="flex flex-wrap gap-x-2 text-[13px] text-muted-foreground">
            <span className="text-foreground">{listing.publisherName}</span>
            {listing.category ? <span>· {listing.category}</span> : null}
            <span>
              · {listing.installCount.toLocaleString()}{" "}
              {listing.installCount === 1 ? "install" : "installs"}
            </span>
          </p>
        </div>
        <div className="flex items-center gap-2">
          <MoreActions slug={listing.slug} />
          {blocked ? null : (
            <Button
              className="h-9 rounded-full bg-foreground px-5 text-background hover:bg-foreground/85"
              disabled={install.isPending || !preview.data}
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

      <MoreInCategory listing={listing} />
    </div>
  );
}

/**
 * One listing, and the place to install it. An agent is checked against this
 * workspace first, so the person sees what it will lack before installing.
 */
export function MarketplaceListingPage() {
  const { slug = "" } = useParams();
  const result = useMarketplaceListing(slug);

  return (
    <div className="mx-auto min-w-0 max-w-4xl space-y-6">
      <Link
        className="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground"
        to={PAGE_PATHS.marketplace}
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
          key={result.data.listing.slug}
          listing={result.data.listing}
        />
      ) : null}
    </div>
  );
}
