import { FormField } from "@nakama/ui/form-field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@nakama/ui/input-group";
import { ViewIcon, ViewOffIcon } from "hugeicons-react";
import type { useProviderSetupForm } from "@/hooks/use-provider-setup-form";
import { apiKeyPlaceholder, isLocalBaseUrl } from "@/lib/models";

const BUY_TOKENS_URL = "https://withnakama.com/tokens";

// The key error, or the result of the live check after leaving the field.
function ApiKeyFieldFooter({
  form,
}: {
  form: ReturnType<typeof useProviderSetupForm>;
}) {
  if (form.apiKeyError) {
    return (
      <p className="text-destructive text-sm" id="api-key-error" role="alert">
        {form.apiKeyError}
      </p>
    );
  }

  if (form.keyCheck?.key !== form.apiKey.trim()) {
    return null;
  }

  return (
    <p
      className={
        form.keyCheck.status === "ok"
          ? "text-emerald-700 text-sm dark:text-emerald-300"
          : "text-muted-foreground text-sm"
      }
      role="status"
    >
      {form.keyCheck.status === "ok" ? "Key works" : "Checking key…"}
    </p>
  );
}

export function ProviderSetupApiKeyField({
  apiKeyOptional,
  density,
  form,
}: {
  apiKeyOptional: boolean;
  density: "default" | "compact";
  form: ReturnType<typeof useProviderSetupForm>;
}) {
  const hostedCustomEndpoint =
    form.selectedProvider === "openai_compatible" &&
    !isLocalBaseUrl(form.baseUrl);

  return (
    <FormField
      density={density}
      footer={
        <>
          <ApiKeyFieldFooter form={form} />
          {form.selectedOptionKey === "nakama_cloud_tokens" ? (
            <a
              className="block w-fit font-medium text-primary text-sm underline-offset-2 hover:underline"
              href={BUY_TOKENS_URL}
              rel="noreferrer"
              target="_blank"
            >
              Buy tokens
            </a>
          ) : null}
        </>
      }
      id="api-key"
      label={
        apiKeyOptional && !hostedCustomEndpoint
          ? "API key (optional)"
          : hostedCustomEndpoint && form.displayName.trim()
            ? `API key for ${form.displayName.trim()}`
            : "API key"
      }
    >
      <InputGroup>
        <InputGroupInput
          aria-describedby={form.apiKeyError ? "api-key-error" : undefined}
          aria-invalid={form.apiKeyError != null}
          autoComplete="off"
          className="!rounded-l-md pl-3"
          disabled={form.busy}
          id="api-key"
          onBlur={form.handleApiKeyBlur}
          onChange={(event) => form.handleApiKeyChange(event.target.value)}
          placeholder={
            hostedCustomEndpoint
              ? "sk-…"
              : apiKeyPlaceholder(form.selectedProvider)
          }
          type={form.showApiKey ? "text" : "password"}
          value={form.apiKey}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            aria-label={form.showApiKey ? "Hide API key" : "Show API key"}
            onClick={() => form.setShowApiKey((current) => !current)}
            size="icon-sm"
          >
            {form.showApiKey ? <ViewOffIcon /> : <ViewIcon />}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </FormField>
  );
}
