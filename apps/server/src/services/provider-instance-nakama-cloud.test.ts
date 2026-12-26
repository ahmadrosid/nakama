import { describe, expect, test } from "bun:test";
import type { ProviderInstance } from "@nakama/core";
import {
  countModelsForInstance,
  mergeModelsForConfig,
  modelExistsOnInstance,
  resolveProfileProviderSelection,
} from "./provider-instance-helpers";

describe("Nakama Cloud workspace models", () => {
  const cloud: ProviderInstance = {
    apiKey: "",
    baseUrl: "https://team.example.com",
    createdAt: "2026-12-26T00:00:00.000Z",
    customModels: [
      {
        contextWindow: 272_000,
        default: true,
        id: "openai-main::gpt-5.6-terra",
        name: "GPT-5.6-Terra",
        supportsThinking: true,
        supportsVision: true,
      },
      { id: "anthropic-main::claude", name: "Claude" },
    ],
    id: "nakama-cloud",
    label: "Nakama Cloud",
    type: "nakama_cloud",
  };

  test("lists and counts the models saved at sign-in", () => {
    expect(countModelsForInstance(cloud)).toBe(2);

    const models = mergeModelsForConfig([cloud]);

    expect(models.map((model) => model.id)).toEqual([
      "openai-main::gpt-5.6-terra",
      "anthropic-main::claude",
    ]);
    expect(models[0]).toMatchObject({
      contextWindow: 272_000,
      default: true,
      provider: "nakama_cloud",
      providerId: "nakama-cloud",
      supportsThinking: true,
      supportsVision: true,
    });
  });

  test("a listed model can be selected, a removed one cannot", () => {
    expect(modelExistsOnInstance(cloud, "anthropic-main::claude")).toBe(true);
    expect(modelExistsOnInstance(cloud, "anthropic-main::gone")).toBe(false);
    expect(
      resolveProfileProviderSelection({
        defaultProviderId: null,
        profileModel: "nakama-cloud::anthropic-main::claude",
        providers: [cloud],
      })
    ).toMatchObject({
      instance: { id: "nakama-cloud" },
      model: "anthropic-main::claude",
    });
  });
});
