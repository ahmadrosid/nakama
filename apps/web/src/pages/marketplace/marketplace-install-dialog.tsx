import type {
  MarketplaceListing,
  ProfilePackSkippedItem,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@nakama/ui/dialog";
import { toast } from "@nakama/ui/toast";
import { useNavigate } from "react-router-dom";
import {
  useInstallMarketplaceListing,
  useMarketplaceInstallPreview,
} from "@/hooks/use-marketplace";
import { formatError } from "@/lib/client";
import { PAGE_PATHS, profilePath } from "@/lib/navigation";

function Needs({ label, names }: { label: string; names: string[] }) {
  if (names.length === 0) {
    return null;
  }

  return (
    <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-words">{names.join(", ")}</dd>
    </div>
  );
}

function Skipped({ items }: { items: ProfilePackSkippedItem[] }) {
  if (items.length === 0) {
    return null;
  }

  return (
    <div className="space-y-1.5">
      <p className="font-medium text-sm">
        Not in this workspace, so the agent starts without them
      </p>
      <ul className="space-y-1" data-marketplace-skipped>
        {items.map((item) => (
          <li
            className="rounded-md bg-amber-500/10 px-2 py-1 text-amber-700 text-xs dark:text-amber-400"
            key={item.path}
          >
            {item.reason}
          </li>
        ))}
      </ul>
    </div>
  );
}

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

function ListingDetails({ listing }: { listing: MarketplaceListing }) {
  const { agent, plugin } = listing;

  return (
    <>
      {listing.description ? (
        <p className="whitespace-pre-wrap text-muted-foreground leading-relaxed">
          {listing.description}
        </p>
      ) : null}

      <dl className="space-y-1.5">
        <Needs label="Published by" names={[listing.publisherName]} />
        {agent ? (
          <>
            <Needs label="Model" names={agent.model ? [agent.model] : []} />
            <Needs label="Tools" names={agent.toolNames} />
            <Needs label="Skills" names={agent.skillNames} />
            <Needs label="MCP servers" names={agent.mcpServerNames} />
            <Needs label="Connectors" names={agent.composioToolkitSlugs} />
          </>
        ) : null}
        {plugin ? (
          <Needs
            label="npm package"
            names={[`${plugin.packageName}@${plugin.version}`]}
          />
        ) : null}
      </dl>
    </>
  );
}

/**
 * Shows one listing and installs it. An agent is checked against this
 * workspace first, so the person sees what it will lack before installing.
 */
export function MarketplaceInstallDialog({
  canInstallAgents,
  canInstallPlugins,
  listing,
  onClose,
  orgId,
}: {
  canInstallAgents: boolean;
  canInstallPlugins: boolean;
  listing: MarketplaceListing;
  onClose: () => void;
  orgId: string;
}) {
  const navigate = useNavigate();

  const blocked =
    listing.kind === "plugin" ? !canInstallPlugins : !canInstallAgents;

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

      onClose();

      if (installed.kind === "agent" && installed.profileId) {
        toast(`${listing.name} is installed.`);
        navigate(profilePath(installed.profileId));
      } else {
        toast(`${listing.name} is installed. Turn it on to use it.`);
        navigate(PAGE_PATHS["plugin-management"]);
      }
    } catch {
      // The dialog shows install.error.
    }
  }

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!(open || install.isPending)) {
          onClose();
        }
      }}
      open
    >
      <DialogContent className="gap-5 p-6 sm:max-w-lg">
        <DialogHeader className="gap-2">
          <DialogTitle>{listing.name}</DialogTitle>
          <DialogDescription>{listing.summary}</DialogDescription>
        </DialogHeader>

        <div className="max-h-[50vh] space-y-4 overflow-y-auto text-sm">
          <ListingDetails listing={listing} />
          <p className="text-muted-foreground">
            {installNote(listing, blocked)}
          </p>

          <Skipped items={preview.data?.skippedAssignments ?? []} />

          {error ? (
            <p
              className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
              role="alert"
            >
              {formatError(error)}
            </p>
          ) : null}
        </div>

        <DialogFooter className="gap-3 border-t-0 bg-transparent p-0 sm:justify-end">
          <Button
            disabled={install.isPending}
            onClick={onClose}
            type="button"
            variant="outline"
          >
            {blocked ? "Close" : "Cancel"}
          </Button>
          {blocked ? null : (
            <Button
              disabled={install.isPending || !preview.data}
              onClick={() => void handleInstall()}
              type="button"
            >
              {install.isPending ? "Installing…" : "Install"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
