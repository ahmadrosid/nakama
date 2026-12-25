import { describe, expect, spyOn, test } from "bun:test";
import type { LookupAddress, LookupAllOptions } from "node:dns";
import * as dnsModule from "node:dns/promises";
import { NakamaApiError } from "@nakama/core";
import { fetchOllamaModels } from "../providers/ollama/models";
import { asTestFetch } from "../providers/test-helpers";
import { McpClientManager } from "./mcp-client-manager";
import { assertNotLinkLocal, fetchNotLinkLocal } from "./mcp-fetch";

const dns: {
  lookup(hostname: string, options: LookupAllOptions): Promise<LookupAddress[]>;
} = dnsModule;

describe("MCP remote fetch", () => {
  test.each(["init", "request", "deadline"] as const)(
    "stops waiting for DNS with the %s signal and ignores late results",
    async (source) => {
      const lookup = Promise.withResolvers<LookupAddress[]>();

      using dnsSpy = spyOn(dns, "lookup").mockImplementation(
        () => lookup.promise
      );

      using fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
        asTestFetch(async () => new Response("unexpected"))
      );

      const controller = new AbortController();
      const reason = new Error("cancelled DNS");
      const realTimeout = AbortSignal.timeout;

      using deadlineSpy = spyOn(AbortSignal, "timeout").mockImplementation(
        (ms) => (source === "deadline" ? controller.signal : realTimeout(ms))
      );

      const url = "https://pending.invalid/mcp";
      let outcome = "pending";
      let failure: Error | undefined;

      const pending = (
        source === "request"
          ? fetchNotLinkLocal(new Request(url, { signal: controller.signal }))
          : fetchNotLinkLocal(
              url,
              source === "deadline" ? undefined : { signal: controller.signal }
            )
      ).then(
        () => {
          outcome = "fulfilled";
        },
        (error: Error) => {
          outcome = "rejected";
          failure = error;
        }
      );

      try {
        controller.abort(reason);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(outcome).toBe("rejected");
        // A caller's abort keeps its reason; the deadline says what timed out.
        expect(source === "deadline" ? failure?.cause : failure).toBe(reason);
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(dnsSpy).toHaveBeenCalledTimes(1);
        expect(deadlineSpy).toHaveBeenCalledWith(5000);
      } finally {
        lookup.resolve([{ address: "127.0.0.1", family: 4 }]);
        await pending;
      }

      expect(fetchSpy).not.toHaveBeenCalled();
    }
  );

  test.each([false, true])(
    "DNS results with a link-local address: %s",
    async (linkLocal) => {
      using dnsSpy = spyOn(dns, "lookup").mockImplementation(async () => [
        { address: "127.0.0.1", family: 4 },
        {
          address: linkLocal ? "fe80::1" : "10.0.0.5",
          family: linkLocal ? 6 : 4,
        },
      ]);

      using fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
        asTestFetch(async () => new Response("ok"))
      );

      const pending = fetchNotLinkLocal("https://resolved.invalid/mcp");

      if (linkLocal) {
        await expect(pending).rejects.toThrow();
        expect(fetchSpy).not.toHaveBeenCalled();
      } else {
        expect((await pending).status).toBe(200);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
      }

      expect(dnsSpy).toHaveBeenCalledTimes(1);
    }
  );

  test("refuses link-local addresses, including the cloud metadata host", async () => {
    for (const host of [
      "169.254.169.254",
      "[fe80::1]",
      "fe80::1%lo0",
      "::ffff:169.254.169.254",
      "[::ffff:a9fe:a9fe]",
      "[::a9fe:a9fe]",
      "[64:ff9b::a9fe:a9fe]",
      new URL("http://[::ffff:169.254.169.254]/").hostname,
    ]) {
      await expect(assertNotLinkLocal(host)).rejects.toThrow("link-local");
    }
  });

  test("keeps loopback and private hosts reachable", async () => {
    for (const host of [
      "127.0.0.1",
      "10.0.0.5",
      "192.168.1.20",
      "[::1]",
      "[::ffff:7f00:1]",
      "[::ffff:a00:5]",
    ]) {
      await expect(assertNotLinkLocal(host)).resolves.toBeUndefined();
    }
  });

  test.each([
    "http://169.254.169.254/latest/meta-data/",
    "http://[::ffff:169.254.169.254]/latest/meta-data/",
  ])("a redirect to %s is refused before it is followed", async (location) => {
    const seen: string[] = [];

    using fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      asTestFetch(async (input) => {
        const url = input instanceof Request ? input.url : String(input);
        seen.push(url);

        return new Response(null, {
          headers: { location },
          status: 302,
        });
      })
    );

    await expect(
      fetchNotLinkLocal("http://127.0.0.1:9/models")
    ).rejects.toThrow("link-local");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(seen).toEqual(["http://127.0.0.1:9/models"]);
  });

  test("follows a safe redirect, keeps the POST body on 307 and drops credentials cross-origin", async () => {
    const calls: { auth: string | null; body: string; url: string }[] = [];

    using _fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      asTestFetch(async (input, init) => {
        const request = new Request(input, init);
        calls.push({
          auth: request.headers.get("authorization"),
          body: await request.text(),
          url: request.url,
        });

        return calls.length === 1
          ? new Response(null, {
              headers: { location: "http://10.0.0.5/v1/images" },
              status: 307,
            })
          : new Response("ok");
      })
    );

    const response = await fetchNotLinkLocal("http://127.0.0.1:9/v1/images", {
      body: "{}",
      headers: { Authorization: "Bearer secret" },
      method: "POST",
    });

    expect(response.status).toBe(200);
    expect(calls).toEqual([
      {
        auth: "Bearer secret",
        body: "{}",
        url: "http://127.0.0.1:9/v1/images",
      },
      { auth: null, body: "{}", url: "http://10.0.0.5/v1/images" },
    ]);
  });

  test("an Ollama base URL on the metadata address is refused before any request", async () => {
    using fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      asTestFetch(async () => new Response("{}"))
    );

    const pending = fetchOllamaModels("http://169.254.169.254/v1");

    // A 400 from the guard, not the 502 "cannot reach" of a dead host.
    await expect(pending).rejects.toBeInstanceOf(NakamaApiError);
    await expect(pending).rejects.toMatchObject({ status: 400 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("an HTTP MCP server on the metadata address is refused before any request", async () => {
    const manager = new McpClientManager();

    await expect(
      manager.ensureConnected(
        {
          cachedTools: [],
          config: { url: "http://169.254.169.254/mcp" },
          createdAt: "",
          enabled: true,
          id: "metadata",
          lastError: null,
          name: "metadata",
          status: "disconnected",
          transport: "http",
          updatedAt: "",
        },
        "org_1",
        "profile_1"
      )
    ).rejects.toThrow("link-local");

    await manager.disconnectAll();
  });
});
