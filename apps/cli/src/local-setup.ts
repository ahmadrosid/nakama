import { NakamaApiError, type NakamaClient } from "@nakama/client";
import {
  type ProviderModelOption,
  promptForProviderConfig,
  slugifyProfileName,
  type UserProviderName,
} from "@nakama/core";
import { defaultDiscoveryBaseUrl } from "@nakama/core/discovery-providers";
import { promptLine } from "./prompt";
import { createRemoteConnection, readPassword } from "./setup";
import { printLine } from "./terminal-safe";

const SETUP_GUIDE_URL = "https://ahmadrosid.github.io/nakama/first-time-setup";

/**
 * First-run setup against a local server: the admin and organization, then the
 * provider. The local token may not add a provider, so this signs in as the
 * admin. That session stays in memory and is revoked when setup ends.
 */
export async function runLocalSetup(
  serverUrl: string,
  userConfigured: boolean,
  signal?: AbortSignal
): Promise<void> {
  if (!(process.stdin.isTTY && process.stdout.isTTY)) {
    throw new Error(
      `Nakama setup is not finished. Run the CLI in an interactive terminal, or use the dashboard: ${SETUP_GUIDE_URL}`
    );
  }

  const admin = await createRemoteConnection(serverUrl, {
    secretStore: {
      delete: async () => false,
      get: async () => null,
      set: async () => {},
    },
  });

  try {
    if (userConfigured) {
      await signInAdmin(admin, signal);
    } else {
      await createAdmin(admin.client);
    }

    while (!(await admin.client.health()).providerConfigured) {
      try {
        await configureProvider(admin.client);
        break;
      } catch (error) {
        // The server refused what was typed, so ask again.
        if (!(error instanceof NakamaApiError && error.status === 400)) {
          throw error;
        }

        printLine(`\n${error.message}\n`);
      }
    }
  } finally {
    await admin.logout().catch((error: Error) => printLine(error.message));
  }
}

async function createAdmin(client: NakamaClient): Promise<void> {
  console.log("Nakama admin setup\n");
  console.log("No admin user found. Let's create one.\n");

  while (true) {
    const name = await promptRequired("Name: ");
    const email = await promptRequired("Email: ");
    const password = await promptNewPassword();
    const organizationName = await promptRequired("Organization name: ");
    const defaultSlug = slugifyProfileName(organizationName);

    const slug =
      (await promptText(`Organization slug (${defaultSlug}): `)) || defaultSlug;

    try {
      await client.setupUser({
        admin: { email, name, password },
        organization: { name: organizationName, slug },
      });
      console.log("Admin user created successfully.\n");

      return;
    } catch (error) {
      // The server refused what was typed, so ask again.
      if (!(error instanceof NakamaApiError && error.status === 400)) {
        throw error;
      }

      printLine(`\n${error.message}\n`);
    }
  }
}

async function signInAdmin(
  admin: Awaited<ReturnType<typeof createRemoteConnection>>,
  signal?: AbortSignal
): Promise<void> {
  console.log("Nakama setup\n");
  console.log("No provider found. Sign in as the admin to add one.");
  console.log(`Or use the dashboard: ${SETUP_GUIDE_URL}\n`);

  while (true) {
    const email = await promptRequired("Email: ");
    const password = await readPassword("Password: ");

    try {
      const user = await admin.login(email, password, signal);

      if (user.isPlatformAdmin) {
        return;
      }

      await admin.logout();
      console.log("\nThis user is not a platform admin.\n");
    } catch (error) {
      if (!(error instanceof NakamaApiError && error.status === 401)) {
        throw error;
      }

      // The server's message tells a wrong password from a missing MFA code.
      printLine(`\n${error.message}\n`);
    }
  }
}

async function promptText(prompt: string): Promise<string> {
  return (await promptLine(prompt)).text.trim();
}

async function promptRequired(prompt: string): Promise<string> {
  while (true) {
    const value = await promptText(prompt);

    if (value) {
      return value;
    }
  }
}

async function promptNewPassword(): Promise<string> {
  while (true) {
    const password = await readPassword("Password: ");

    if (password.trim().length < 8) {
      console.log("Password must be at least 8 characters.");
    } else if (password === (await readPassword("Confirm password: "))) {
      return password;
    } else {
      console.log("Passwords do not match.");
    }
  }
}

async function configureProvider(client: NakamaClient): Promise<void> {
  const catalog = await client.getModels();
  const modelHelpers = createModelHelpers(catalog.models);

  console.log("Let's configure a provider.\n");

  const config = await promptForProviderConfig({
    discoverModels: async (provider, apiKey) => {
      if (provider === "netra" || provider === "opencode_go") {
        const response = await client.discoverModels({ apiKey, provider });

        return response.models.map((model) => {
          const custom = response.customModels?.find(
            (entry) => entry.id === model.id
          );

          return custom?.cachedInputPerMillionUsd !== undefined ||
            custom?.recommendedApi !== undefined
            ? {
                ...model,
                ...(custom.cachedInputPerMillionUsd !== undefined && {
                  cachedInputPerMillionUsd: custom.cachedInputPerMillionUsd,
                }),
                ...(custom.recommendedApi !== undefined && {
                  recommendedApi: custom.recommendedApi,
                }),
              }
            : model;
        });
      }

      const baseUrl = defaultDiscoveryBaseUrl(provider);

      // No fixed endpoint to list from: the prompt takes the ID as typed.
      if (!baseUrl) {
        return [];
      }

      const response = await client.discoverModels({ apiKey, baseUrl });

      return response.models;
    },
    question: promptText,
    writeLine: (line) => printLine(line),
    ...modelHelpers,
  });

  const instance = config.providers[0]!;

  const model =
    instance.customModels?.find((entry) => entry.default)?.id ??
    instance.customModels?.[0]?.id ??
    modelHelpers.getDefaultModel(instance.type);

  const result = await client.createProvider({
    baseUrl: instance.baseUrl,
    customModels: instance.customModels,
    hostMode: instance.hostMode,
    label: instance.type === "openai_compatible" ? instance.label : undefined,
    model,
    type: instance.type,
    wireApi: instance.wireApi,
  });

  if (instance.apiKey) {
    try {
      await client.setProviderSecret(result.provider.id, instance.apiKey);
    } catch (error) {
      // 409: the server's environment already holds this key, so the provider works.
      if (!(error instanceof NakamaApiError && error.status === 409)) {
        await client.deleteProvider(result.provider.id);
        throw error;
      }

      printLine(`\n${error.message}`);
    }
  }

  // A setup that stopped before its key was saved left a default provider that
  // cannot run, and the server keeps the first default.
  if (result.defaultProviderId !== result.provider.id) {
    await client.setDefaultProvider(result.provider.id);
  }

  printLine(
    `\nProvider configured (${result.provider.type}, ${result.initialModel}).`
  );
  console.log("Provider settings saved.\n");
}

function createModelHelpers(models: ProviderModelOption[]) {
  return {
    getDefaultModel: (provider: UserProviderName) => {
      const providerModels = models.filter(
        (model) => model.provider === provider
      );

      return (
        providerModels.find((model) => model.default)?.id ??
        providerModels[0]?.id ??
        "gpt-6-luna"
      );
    },
    getModelById: (modelId: string) =>
      models.find((model) => model.id === modelId),
    getModelsForProvider: (provider: UserProviderName) =>
      models.filter((model) => model.provider === provider),
  };
}
