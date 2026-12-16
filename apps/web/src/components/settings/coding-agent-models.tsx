import type { CodingAgentProviderSummary } from "@nakama/core/contract";
import { Checkbox } from "@nakama/ui/checkbox";
import { FormField } from "@nakama/ui/form-field";
import { Spinner } from "@nakama/ui/spinner";

type CodingAgentModel = CodingAgentProviderSummary["models"][number];

/** Ticks the coding agent models the agent picker shows. */
export function CodingAgentModelChecklist({
  disabled,
  enabled,
  models,
  onChange,
}: {
  disabled: boolean;
  enabled: ReadonlySet<string>;
  models: CodingAgentModel[];
  onChange: (enabled: ReadonlySet<string>) => void;
}) {
  return (
    <ul className="max-h-72 divide-y divide-border overflow-y-auto rounded-lg border border-border">
      {models.map((model) => (
        <li key={model.id}>
          <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5 text-sm">
            <Checkbox
              checked={enabled.has(model.id)}
              disabled={disabled}
              onCheckedChange={(checked) => {
                const next = new Set(enabled);

                if (checked) {
                  next.add(model.id);
                } else {
                  next.delete(model.id);
                }

                onChange(next);
              }}
            />
            <span className="min-w-0 flex-1 truncate text-foreground">
              {model.name}
            </span>
          </label>
        </li>
      ))}
    </ul>
  );
}

/** The Models field of Add provider for a coding agent, while the agent starts and after. */
export function CodingAgentModelsField({
  disabled,
  enabled,
  error,
  label,
  loading,
  models,
  onChange,
}: {
  disabled: boolean;
  enabled: ReadonlySet<string>;
  error: string | null;
  label: string;
  loading: boolean;
  models: CodingAgentModel[];
  onChange: (enabled: ReadonlySet<string>) => void;
}) {
  return (
    <FormField id="coding-agent-models" label="Models">
      {loading ? (
        <p className="flex items-center gap-2 text-muted-foreground text-sm">
          <Spinner />
          Starting {label}…
        </p>
      ) : error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : (
        <CodingAgentModelChecklist
          disabled={disabled}
          enabled={enabled}
          models={models}
          onChange={onChange}
        />
      )}
    </FormField>
  );
}
