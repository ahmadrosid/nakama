import * as acp from "@agentclientprotocol/sdk";
import type { AcpSessionSetting } from "@nakama/core";
import type { LiveSession } from "./acp-provider";

/**
 * Keeps the settings the composer can change: select lists such as the model
 * and reasoning effort. Boolean settings are not shown yet.
 */
export function toAcpSessionSettings(
  configOptions: acp.SessionConfigOption[]
): AcpSessionSetting[] {
  return configOptions.flatMap((option) => {
    if (option.type !== "select") {
      return [];
    }

    return [
      {
        category: option.category ?? null,
        currentValue: option.currentValue,
        id: option.id,
        name: option.name,
        options: option.options.flatMap((entry) =>
          "options" in entry
            ? entry.options.map((item) => ({
                name: item.name,
                value: item.value,
              }))
            : [{ name: entry.name, value: entry.value }]
        ),
      },
    ];
  });
}

export async function changeOption(
  live: LiveSession,
  configId: string,
  value: string
): Promise<void> {
  const response = await live.process.connection.request(
    acp.methods.agent.session.setConfigOption,
    // SAFETY: ensureSession sets sessionId before a setting changes.
    { configId, sessionId: live.sessionId as string, value }
  );

  live.configOptions = response.configOptions;
}

export function optionAccepts(
  value: string
): (
  entry: { value: string } | { options: Array<{ value: string }> }
) => boolean {
  return (entry) =>
    "options" in entry
      ? entry.options.some((item) => item.value === value)
      : entry.value === value;
}
