import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { parseOptionalQueryEnum, readJson, readOptionalJson } from "./shared";

const URL = "http://localhost:4310/test";

describe("readOptionalJson", () => {
  const schema = z.object({ enabled: z.boolean() });

  test("rejects malformed non-empty JSON", async () => {
    const request = new Request(URL, { body: "{", method: "POST" });

    await expect(
      readOptionalJson(request, { enabled: false }, schema)
    ).rejects.toMatchObject({
      status: 400,
    });
  });

  test("rejects JSON that does not match the schema", async () => {
    const request = new Request(URL, {
      body: JSON.stringify({ enabled: "yes" }),
      method: "POST",
    });

    await expect(
      readOptionalJson(request, { enabled: false }, schema)
    ).rejects.toMatchObject({
      status: 400,
    });
  });
});

describe("readJson", () => {
  const schema = z.object({ enabled: z.boolean() });

  test("preserves malformed JSON rejection", async () => {
    const request = new Request(URL, { body: "{", method: "POST" });

    await expect(readJson(request, schema)).rejects.toMatchObject({
      status: 400,
    });
  });
});

describe("parseOptionalQueryEnum", () => {
  test("rejects unknown values", () => {
    expect(() =>
      parseOptionalQueryEnum("unknown", ["pending", "applied"])
    ).toThrow();
  });
});
