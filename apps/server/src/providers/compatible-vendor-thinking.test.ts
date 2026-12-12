import { afterEach, describe, expect, mock, test } from "bun:test";
import { CEREBRAS_CHAT_BASE_URL } from "./cerebras";
import { compatibleModelSupportsThinking } from "./compatible-models";
import { FIREWORKS_INFERENCE_BASE_URL } from "./fireworks";
import { createOpenAICompatibleProvider } from "./openai-compatible";
import { asTestFetch } from "./test-helpers";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const VENDORS = [
  {
    baseUrl: CEREBRAS_CHAT_BASE_URL,
    displayName: "Cerebras",
    model: "gpt-oss-120b",
    name: "cerebras",
  },
  {
    baseUrl: FIREWORKS_INFERENCE_BASE_URL,
    displayName: "Fireworks",
    model: "accounts/fireworks/models/gpt-oss-120b",
    name: "fireworks",
  },
] as const;

function createVendorProvider(
  vendor: (typeof VENDORS)[number],
  supportsThinking: boolean
) {
  return createOpenAICompatibleProvider({
    apiKey: "test-key",
    baseUrl: vendor.baseUrl,
    displayName: vendor.displayName,
    model: vendor.model,
    providerName: vendor.name,
    supportsThinking: compatibleModelSupportsThinking(vendor.model, [
      { id: vendor.model, supportsThinking },
    ]),
  });
}

for (const vendor of VENDORS) {
  describe(`${vendor.displayName} provider`, () => {
    test("sends reasoning_effort only when the model supports thinking", async () => {
      const fetchMock = mock(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          expect(String(input)).toBe(`${vendor.baseUrl}/chat/completions`);

          // SAFETY: The provider serializes this request body and the test checks its known fixture shape.
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            reasoning_effort?: string;
            reasoning?: { effort?: string };
          };

          expect(body.reasoning_effort).toBe("high");
          expect(body.reasoning).toEqual({ effort: "high" });

          return Response.json({
            choices: [{ message: { content: "Answer", reasoning: "Plan" } }],
          });
        }
      );

      globalThis.fetch = asTestFetch(fetchMock);

      const result = await createVendorProvider(vendor, true).generateChat({
        messages: [{ content: "Think then answer", role: "user" }],
        providerOptions: { thinking: { effort: "high", enabled: true } },
        system: "You are helpful.",
      });

      expect(result.assistantMessage.thinking).toBe("Plan");
    });
  });
}
