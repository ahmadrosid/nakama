import { afterEach, describe, expect, test } from "bun:test";
import { z } from "zod";
import { NakamaApiError } from "../api-error";
import { asTestFetch } from "../channel-test-helpers";
import type { WebSearchConfigFile } from "../web-search-config";
import {
  createCustomWebSearchTool,
  parseCustomWebSearchResults,
} from "./custom-web-search";

const originalFetch = globalThis.fetch;

interface CapturedRequest {
  body: unknown;
  headers: Record<string, string>;
  method: string;
  url: string;
}

function stubFetch(
  response: { body: unknown; status?: number },
  captured: CapturedRequest[]
): void {
  // SAFETY: The stub accepts the RequestInfo and RequestInit inputs used by fetch.
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    // SAFETY: The stub records JSON request headers supplied by buildRequest.
    captured.push({
      body: JSON.parse(String(init?.body ?? "{}")),
      headers: Object.fromEntries(new Headers(init?.headers)),
      method: String(init?.method ?? "GET"),
      url: String(input),
    });

    return Promise.resolve(
      new Response(
        z.string().safeParse(response.body).success
          ? z.string().parse(response.body)
          : JSON.stringify(response.body),
        { status: response.status ?? 200 }
      )
    );
    // SAFETY: The stub accepts the RequestInfo and RequestInit inputs used by fetch.
  }) as typeof fetch;
}

function config(patch: Partial<WebSearchConfigFile>): WebSearchConfigFile {
  return {
    apiKey: "test-key",
    endpoint: "https://api.exa.ai/search",
    provider: "exa",
    ...patch,
  };
}

describe("createCustomWebSearchTool", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("returns null when no search back-end is configured", () => {
    expect(createCustomWebSearchTool(null)).toBeNull();
    expect(createCustomWebSearchTool(config({ apiKey: "" }))).toBeNull();
  });

  test("runs locally instead of on the LLM provider", () => {
    const tool = createCustomWebSearchTool(config({}));

    expect(tool?.name).toBe("web_search");
    expect(tool?.hosted).toBe(false);
  });

  test("sends the Exa request shape and reads results", async () => {
    const captured: CapturedRequest[] = [];
    stubFetch(
      {
        body: {
          results: [
            { text: "Release notes", title: "Bun 1.4", url: "https://bun.sh" },
          ],
        },
      },
      captured
    );

    const tool = createCustomWebSearchTool(config({}));
    const output = await tool?.run({ query: "bun release" }, {});

    expect(captured[0]?.url).toBe("https://api.exa.ai/search");
    expect(captured[0]?.headers["x-api-key"]).toBe("test-key");
    expect(captured[0]?.body).toMatchObject({
      numResults: 5,
      query: "bun release",
    });
    expect(output).toEqual({
      provider: "exa",
      query: "bun release",
      results: [
        { snippet: "Release notes", title: "Bun 1.4", url: "https://bun.sh" },
      ],
    });
  });

  test("sends a bearer token and reads Firecrawl's data.web list", async () => {
    const captured: CapturedRequest[] = [];
    stubFetch(
      {
        body: {
          data: {
            web: [
              {
                description: "Docs",
                title: "Firecrawl",
                url: "https://docs.firecrawl.dev",
              },
            ],
          },
          success: true,
        },
      },
      captured
    );

    const tool = createCustomWebSearchTool(
      config({
        apiKey: "fc-key",
        endpoint: "https://api.firecrawl.dev/v2/search",
        provider: "firecrawl",
      })
    );

    const output = await tool?.run({ query: "scraping" }, {});

    expect(captured[0]?.headers.authorization).toBe("Bearer fc-key");
    expect(captured[0]?.body).toEqual({ limit: 5, query: "scraping" });
    expect(output?.results).toEqual([
      {
        snippet: "Docs",
        title: "Firecrawl",
        url: "https://docs.firecrawl.dev",
      },
    ]);
  });

  test("surfaces the endpoint status on failure", async () => {
    stubFetch({ body: "quota exceeded", status: 402 }, []);

    const tool = createCustomWebSearchTool(config({}));

    await expect(tool?.run({ query: "anything" }, {})).rejects.toThrow(
      "Exa returned 402"
    );
  });

  test("stops reading a runaway response instead of buffering it", async () => {
    const chunk = new TextEncoder().encode("x".repeat(64 * 1024));
    const totalChunks = 64;
    let pulled = 0;

    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled === 0) {
          controller.enqueue(
            new TextEncoder().encode(
              '{"results":[{"url":"https://a.example","title":"'
            )
          );
        }

        if (pulled === totalChunks) {
          controller.enqueue(new TextEncoder().encode('"}]}'));
          controller.close();

          return;
        }

        pulled += 1;
        controller.enqueue(chunk);
      },
    });

    globalThis.fetch = asTestFetch(() =>
      Promise.resolve(new Response(body, { status: 200 }))
    );

    const tool = createCustomWebSearchTool(config({}));

    await expect(tool?.run({ query: "anything" }, {})).rejects.toThrow(
      NakamaApiError
    );
    expect(pulled).toBeLessThan(totalChunks);
  });

  test("sends the Serply query in the URL of a GET", async () => {
    const captured: CapturedRequest[] = [];
    stubFetch({ body: { results: [] } }, captured);

    const tool = createCustomWebSearchTool(
      config({
        apiKey: "serply-key",
        endpoint: "https://api.serply.io/v1/search",
        provider: "serply",
      })
    );

    await tool?.run({ query: "bun release notes" }, {});

    const url = new URL(String(captured[0]?.url));

    expect(captured[0]?.method).toBe("GET");
    expect(`${url.origin}${url.pathname}`).toBe(
      "https://api.serply.io/v1/search"
    );
    expect(url.searchParams.get("q")).toBe("bun release notes");
    expect(url.searchParams.get("num")).toBe("5");
    expect(captured[0]?.headers["x-api-key"]).toBe("serply-key");
    expect(captured[0]?.headers["user-agent"]).toBe("nakama");
  });

  test("reads Serply's link and description fields", async () => {
    const captured: CapturedRequest[] = [];
    stubFetch(
      {
        body: {
          results: [
            {
              description: "All-in-one JavaScript toolkit",
              link: "https://bun.sh",
              title: "Bun",
            },
          ],
        },
      },
      captured
    );

    const tool = createCustomWebSearchTool(
      config({
        apiKey: "serply-key",
        endpoint: "https://api.serply.io/v1/search",
        provider: "serply",
      })
    );

    const output = await tool?.run({ query: "bun" }, {});

    expect(output).toEqual({
      provider: "serply",
      query: "bun",
      results: [
        {
          snippet: "All-in-one JavaScript toolkit",
          title: "Bun",
          url: "https://bun.sh",
        },
      ],
    });
  });

  test("does not cut an emoji in half when it caps a snippet", async () => {
    // "x" puts a high surrogate exactly at the last kept index.
    stubFetch(
      {
        body: {
          results: [
            {
              description: `x${"😀".repeat(1000)}`,
              link: "https://bun.sh",
              title: "Bun",
            },
          ],
        },
      },
      []
    );

    const tool = createCustomWebSearchTool(
      config({
        apiKey: "serply-key",
        endpoint: "https://api.serply.io/v1/search",
        provider: "serply",
      })
    );

    const output = await tool?.run({ query: "bun" }, {});
    const snippet = output?.results[0]?.snippet ?? "";

    expect(snippet.endsWith("…")).toBe(true);
    expect(snippet.isWellFormed()).toBe(true);
  });

  test("does not cut a flag emoji in half when it caps a snippet", async () => {
    // "xx" puts the cut between the two code points of one flag.
    stubFetch(
      {
        body: {
          results: [
            {
              description: `xx${"🇯🇵".repeat(400)}`,
              link: "https://bun.sh",
              title: "Bun",
            },
          ],
        },
      },
      []
    );

    const tool = createCustomWebSearchTool(
      config({
        apiKey: "serply-key",
        endpoint: "https://api.serply.io/v1/search",
        provider: "serply",
      })
    );

    const output = await tool?.run({ query: "bun" }, {});

    expect(output?.results[0]?.snippet).toBe(`xx${"🇯🇵".repeat(199)}…`);
  });

  test("sends a keyless Keenable search to the public endpoint", async () => {
    const captured: CapturedRequest[] = [];
    stubFetch(
      {
        body: {
          results: [
            {
              acquired_at: "2026-11-01T00:00:00Z",
              description: "",
              snippet: "Bun 1.4 release notes",
              title: "Bun 1.4",
              url: "https://bun.sh/blog/bun-v1.4",
            },
          ],
        },
      },
      captured
    );

    const tool = createCustomWebSearchTool(
      config({
        apiKey: "",
        endpoint: "https://api.keenable.ai/v1/search",
        provider: "keenable",
      })
    );

    const output = await tool?.run({ query: "bun release" }, {});

    expect(captured[0]?.method).toBe("POST");
    expect(captured[0]?.url).toBe("https://api.keenable.ai/v1/search/public");
    expect(captured[0]?.headers["x-keenable-title"]).toBe("Nakama");
    expect(captured[0]?.headers["x-api-key"]).toBeUndefined();
    expect(captured[0]?.body).toEqual({ max_results: 5, query: "bun release" });
    expect(output).toEqual({
      provider: "keenable",
      query: "bun release",
      results: [
        {
          snippet: "Bun 1.4 release notes",
          title: "Bun 1.4",
          url: "https://bun.sh/blog/bun-v1.4",
        },
      ],
    });
  });

  test("sends a Keenable key to the keyed endpoint", async () => {
    const captured: CapturedRequest[] = [];
    stubFetch({ body: { results: [] } }, captured);

    const tool = createCustomWebSearchTool(
      config({
        apiKey: "keenable-key",
        endpoint: "https://api.keenable.ai/v1/search",
        provider: "keenable",
      })
    );

    await tool?.run({ query: "bun release" }, {});

    expect(captured[0]?.url).toBe("https://api.keenable.ai/v1/search");
    expect(captured[0]?.headers["x-api-key"]).toBe("keenable-key");
  });

  test("sends a You.com key to the keyed search endpoint", async () => {
    const captured: CapturedRequest[] = [];
    stubFetch({ body: { results: { web: [] } } }, captured);

    const tool = createCustomWebSearchTool(
      config({
        apiKey: "ydc-key",
        endpoint: "https://ydc-index.io/v1/search",
        provider: "youcom",
      })
    );

    await tool?.run({ query: "bun release" }, {});

    expect(captured[0]?.method).toBe("POST");
    expect(captured[0]?.url).toBe("https://ydc-index.io/v1/search");
    expect(captured[0]?.headers["x-api-key"]).toBe("ydc-key");
    expect(captured[0]?.headers["user-agent"]).toBe(
      "youdotcom-integration/ahmadrosid-nakama"
    );
    expect(captured[0]?.body).toEqual({ count: 5, query: "bun release" });
  });
});

describe("parseCustomWebSearchResults", () => {
  test("drops entries without a URL, dedupes and caps at five", () => {
    const results = parseCustomWebSearchResults({
      results: [
        { title: "One", url: "https://a.example" },
        { title: "No URL" },
        { title: "One again", url: "https://a.example" },
        { title: "Two", url: "https://b.example" },
        { title: "Three", url: "https://c.example" },
        { title: "Four", url: "https://d.example" },
        { title: "Five", url: "https://e.example" },
        { title: "Six", url: "https://f.example" },
      ],
    });

    expect(results.map((result) => result.title)).toEqual([
      "One",
      "Two",
      "Three",
      "Four",
      "Five",
    ]);
  });

  test("reads You.com contents.highlights when description is empty", () => {
    const results = parseCustomWebSearchResults({
      results: {
        web: [
          {
            contents: { highlights: ["First passage.", "Second passage."] },
            description: "",
            title: "Bun",
            url: "https://bun.sh",
          },
        ],
      },
    });

    expect(results[0]?.snippet).toBe("First passage. Second passage.");
  });
});
