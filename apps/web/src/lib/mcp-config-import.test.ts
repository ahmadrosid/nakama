import { describe, expect, test } from "bun:test";
import { parseAddMcpLink, parseMcpConfigJson } from "./mcp-config-import";

describe("parseAddMcpLink", () => {
  test("reads the name, URL and sign-in type", () => {
    expect(
      parseAddMcpLink(
        "#add-mcp?name=monid&url=https%3A%2F%2Fmcp.monid.ai%2Fv1&signin=1"
      )
    ).toEqual({ name: "monid", signIn: true, url: "https://mcp.monid.ai/v1" });
  });

  test("reads a URL that is not percent-encoded, without sign-in", () => {
    expect(
      parseAddMcpLink("#add-mcp?name=Acme&url=https://mcp.acme.test/mcp")
    ).toEqual({
      name: "Acme",
      signIn: false,
      url: "https://mcp.acme.test/mcp",
    });
  });

  test("keeps the query string of a URL that is not percent-encoded", () => {
    expect(
      parseAddMcpLink(
        "#add-mcp?name=acme&url=https://mcp.acme.test/mcp?team=a+b&region=eu&signin=1"
      )
    ).toEqual({
      name: "acme",
      signIn: true,
      url: "https://mcp.acme.test/mcp?team=a+b&region=eu",
    });
  });

  test("rejects other links and missing values", () => {
    expect(parseAddMcpLink("/settings/mcp")).toBeNull();
    expect(parseAddMcpLink("#add-mcp?name=acme")).toBeNull();
    expect(parseAddMcpLink("#add-mcp?url=https://mcp.acme.test")).toBeNull();
  });

  test("rejects a URL that is not http(s) or that carries a secret", () => {
    expect(
      parseAddMcpLink("#add-mcp?name=acme&url=javascript:alert(1)")
    ).toBeNull();
    expect(
      parseAddMcpLink("#add-mcp?name=acme&url=file:///etc/passwd")
    ).toBeNull();
    expect(
      parseAddMcpLink("#add-mcp?name=acme&url=https://user:key@mcp.acme.test")
    ).toBeNull();
  });

  test("rejects a name or URL over the size cap", () => {
    expect(
      parseAddMcpLink(`#add-mcp?name=${"a".repeat(65)}&url=https://a.test`)
    ).toBeNull();
    expect(
      parseAddMcpLink(
        `#add-mcp?name=acme&url=https://a.test/${"a".repeat(2048)}`
      )
    ).toBeNull();
  });
});

describe("parseMcpConfigJson", () => {
  test("parses Cursor-style mcpServers stdio config", () => {
    const result = parseMcpConfigJson(`{
      "mcpServers": {
        "youtube-transcript": {
          "command": "npx",
          "args": ["-y", "youtube-transcript-mcp"]
        }
      }
    }`);

    expect(result).toEqual({
      importedCount: 1,
      ok: true,
      server: {
        config: {
          args: ["-y", "youtube-transcript-mcp"],
          command: "npx",
        },
        name: "youtube-transcript",
        transport: "stdio",
      },
    });
  });

  test("parses HTTP server config", () => {
    const result = parseMcpConfigJson(`{
      "mcpServers": {
        "remote": {
          "url": "https://example.com/mcp",
          "headers": { "Authorization": "Bearer token" }
        }
      }
    }`);

    expect(result?.ok).toBe(true);

    if (!(result && result.ok)) {
      throw new Error("Expected parsed HTTP config.");
    }

    expect(result.server).toEqual({
      config: {
        headers: { Authorization: "Bearer token" },
        url: "https://example.com/mcp",
      },
      name: "remote",
      transport: "http",
    });
  });

  test("parses a bare server object without mcpServers wrapper", () => {
    const result = parseMcpConfigJson(`{
      "command": "npx",
      "args": ["-y", "pkg"]
    }`);

    expect(result?.ok).toBe(true);

    if (!(result && result.ok)) {
      throw new Error("Expected parsed bare config.");
    }

    expect(result.server.name).toBe("mcp-server");
    expect(result.server.transport).toBe("stdio");
  });

  test("returns null for non-json paste", () => {
    expect(parseMcpConfigJson("npx -y pkg")).toBeNull();
  });

  test("returns an error for invalid JSON", () => {
    expect(parseMcpConfigJson("{not-json")).toEqual({
      error: "Invalid JSON.",
      ok: false,
    });
  });

  test("returns an error when mcpServers is empty", () => {
    const result = parseMcpConfigJson(`{ "mcpServers": {} }`);

    expect(result).not.toBeNull();
    expect(result?.ok).toBe(false);
  });

  test("parses OpenCode remote and local servers", () => {
    const remote = parseMcpConfigJson(`{
      "$schema": "https://opencode.ai/config.json",
      "mcp": {
        "nakama-owner": {
          "type": "remote",
          "url": "https://withnakama.com/mcp/owner",
          "enabled": true,
          "headers": { "Authorization": "Bearer token" }
        }
      }
    }`);

    expect(remote).toEqual({
      importedCount: 1,
      ok: true,
      server: {
        config: {
          headers: { Authorization: "Bearer token" },
          url: "https://withnakama.com/mcp/owner",
        },
        name: "nakama-owner",
        transport: "http",
      },
    });

    const local = parseMcpConfigJson(`{
      "mcp": {
        "files": {
          "type": "local",
          "command": ["npx", "-y", "pkg"],
          "environment": { "KEY": "v" }
        }
      }
    }`);

    expect(local).toEqual({
      importedCount: 1,
      ok: true,
      server: {
        config: { args: ["-y", "pkg"], command: "npx", env: { KEY: "v" } },
        name: "files",
        transport: "stdio",
      },
    });
  });
});
