import {
  CODING_AGENT_LABELS,
  type CodingAgentId,
  type UpdateProfileRequest,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { useState } from "react";
import { ProviderSetupFormBody } from "@/components/ProviderSetupForm";
import { useAuth } from "@/context/use-auth";
import {
  useCodingAgentProvidersQuery,
  useCreateCodingAgentProviderMutation,
} from "@/hooks/use-app-queries";
import { useProviderSetupForm } from "@/hooks/use-provider-setup-form";
import { useUpdateProfileMutation } from "@/hooks/use-resource-mutations";
import { client, formatError } from "@/lib/client";
import { encodeModelSelection } from "@/lib/models";

interface SetupStepProviderProps {
  onNext: () => void;
  onSkip: () => void;
}

/** What makes a starter profile run on the provider just added. */
type StarterProfileInput = Pick<UpdateProfileRequest, "acpAgent" | "model">;

export function SetupStepProvider({ onNext, onSkip }: SetupStepProviderProps) {
  const { user } = useAuth();
  const updateProfile = useUpdateProfileMutation();

  const [starterInput, setStarterInput] = useState<StarterProfileInput | null>(
    null
  );

  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const form = useProviderSetupForm({
    onSuccess: ({ initialModel, provider }) =>
      void finishSetup({
        model: encodeModelSelection(provider.id, initialModel),
      }),
  });

  const { data: codingAgents } = useCodingAgentProvidersQuery({
    enabled: user?.isPlatformAdmin === true,
  });

  const [codingAgent, setCodingAgent] = useState<CodingAgentId | null>(null);
  const createCodingAgent = useCreateCodingAgentProviderMutation();

  async function addCodingAgent(agent: CodingAgentId) {
    // Code mode can have added it before: a second add is an error.
    const saved = codingAgents?.providers.find(
      (provider) => provider.agent === agent
    );

    if (saved) {
      await finishSetup({ acpAgent: saved.acpAgent });

      return;
    }

    // Not called after "Set up later": the starter profiles then stay as they are.
    createCodingAgent.mutate(
      { agent },
      { onSuccess: ({ acpAgent }) => void finishSetup({ acpAgent }) }
    );
  }

  async function finishSetup(input: StarterProfileInput) {
    setStarterInput(input);
    setBusy(true);
    setError(null);

    try {
      const { profiles } = await client.listProfiles();

      const starterProfiles = profiles.filter(
        (profile) => profile.isDefault || profile.isSuper
      );

      if (
        !(
          starterProfiles.some((profile) => profile.isDefault) &&
          starterProfiles.some((profile) => profile.isSuper)
        )
      ) {
        throw new Error(
          "Your starter profiles are not ready. Please try again."
        );
      }

      const updates = await Promise.allSettled(
        starterProfiles.map((profile) =>
          updateProfile.mutateAsync({ input, profileId: profile.id })
        )
      );

      const failed = updates.find((update) => update.status === "rejected");

      if (failed?.status === "rejected") {
        throw failed.reason;
      }

      onNext();
    } catch (failure) {
      setError(formatError(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="[&_[type=submit]]:w-full">
      {starterInput ? (
        <div className="space-y-3">
          {error ? (
            <p className="text-destructive text-sm" role="alert">
              {error}
            </p>
          ) : null}
          <Button
            disabled={busy}
            onClick={() => void finishSetup(starterInput)}
            type="button"
          >
            {busy ? "Setting up your assistants…" : "Try again"}
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          <ProviderSetupFormBody
            codingAgent={{
              busy: createCodingAgent.isPending,
              error: createCodingAgent.error
                ? formatError(createCodingAgent.error)
                : null,
              // Like the LLM providers here, it starts with its default models.
              fields: null,
              onSelect: (agent) => {
                setCodingAgent(agent);
                createCodingAgent.reset();
              },
              onSubmit: async () => {
                if (codingAgent) {
                  await addCodingAgent(codingAgent);
                }
              },
              options: (codingAgents?.installedAgents ?? []).map((agent) => ({
                id: agent,
                label: CODING_AGENT_LABELS[agent],
              })),
              selected: codingAgent,
              summary: null,
            }}
            density="compact"
            form={form}
            showHeading={false}
            showModelPicker={false}
            submitLabel="Continue"
          />
          <div className="flex justify-center">
            <button
              className="text-muted-foreground text-sm underline underline-offset-4 transition-colors hover:text-foreground"
              onClick={onSkip}
              type="button"
            >
              Set up later
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
