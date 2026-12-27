import { expect, test } from "bun:test";
import { isOpenRouterModelSlug } from "./openrouter-model-slug";

test.each([
  ["openai/gpt-6", true],
  ["meta/llama-4:free", true],
  ["~anthropic/claude-opus-latest", true],
  ["gpt-6", false],
  ["openai/gpt 6", false],
])("%s is a model slug: %p", (slug, valid) => {
  expect(isOpenRouterModelSlug(slug)).toBe(valid);
});
