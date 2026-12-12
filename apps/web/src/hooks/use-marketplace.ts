import type { MarketplaceListingKind } from "@nakama/core/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { client } from "@/lib/client";
import { invalidateQueries } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";

export function useMarketplaceListings(
  kind: MarketplaceListingKind,
  query: string
) {
  return useQuery({
    queryFn: () => client.listMarketplaceListings({ kind, query }),
    queryKey: queryKeys.marketplace.listings(kind, query),
    staleTime: 60_000,
  });
}

/** What installing the listing into this workspace would do. */
export function useMarketplaceInstallPreview(
  orgId: string,
  slug: string,
  enabled: boolean
) {
  return useQuery({
    enabled,
    queryFn: () => client.previewMarketplaceInstall(slug),
    queryKey: queryKeys.marketplace.preview(orgId, slug),
    retry: false,
    staleTime: 60_000,
  });
}

export function useInstallMarketplaceListing(orgId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (slug: string) => client.installMarketplaceListing(slug),
    onSuccess: async (installed) => {
      await invalidateQueries(
        queryClient,
        installed.kind === "agent"
          ? queryKeys.profiles.all
          : queryKeys.plugins.all(orgId)
      );
    },
  });
}
