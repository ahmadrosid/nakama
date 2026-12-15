import type { ProviderInstanceSummary } from "@nakama/core/contract";
import { useQuery } from "@tanstack/react-query";
import type { useProviderInstanceCard } from "@/components/settings/use-provider-instance-card";
import { client } from "@/lib/client";
import { queryKeys } from "@/lib/query-keys";

export function providerModelCountLabel(modelCount: number): string {
  return modelCount === 1 ? "1 model" : `${modelCount} models`;
}

export function providerKeyActionLabel(
  card: ReturnType<typeof useProviderInstanceCard>,
  hasApiKey: boolean
): string {
  if (card.isXaiOAuth) {
    return hasApiKey ? "Reconnect Grok" : "Connect Grok";
  }

  if (card.isChatgpt) {
    return hasApiKey ? "Reconnect ChatGPT" : "Connect ChatGPT";
  }

  return hasApiKey ? "Update key" : "Add key";
}

export function providerAuthLabel(
  card: ReturnType<typeof useProviderInstanceCard>,
  instance: ProviderInstanceSummary
): string {
  if (instance.secretSource === "environment") {
    return `Env ${instance.secretEnvName}`;
  }

  if (card.isChatgpt || card.isXaiOAuth) {
    return "Sign-in";
  }

  return instance.hasApiKey ? "API key" : "None";
}

function providerCheckWarning(
  status: string | undefined,
  label: string
): string | null {
  switch (status) {
    case "error":
      return "Could not check";
    case "rejected":
      return "Key rejected";
    case "needs-key":
      return "Needs a key";
    case "unreachable":
      return `Cannot reach ${label}`;
    default:
      return null;
  }
}

/**
 * A live check, so a key the provider stopped taking shows in settings and not
 * first in a chat. Once per provider every 10 minutes.
 */
export function useProviderCheck(
  instance: ProviderInstanceSummary,
  checkable: boolean
) {
  const {
    data: check,
    isError,
    isFetching: checking,
    refetch: checkAgain,
  } = useQuery({
    // Local and custom endpoints can be checked without a key.
    enabled: checkable,
    queryFn: () => client.checkProvider(instance.id),
    queryKey: queryKeys.providerCheck(instance.id),
    staleTime: 10 * 60_000,
  });

  const status = isError ? "error" : check?.status;
  const warning = providerCheckWarning(status, instance.label);

  return { checkAgain, checking, status, warning };
}
