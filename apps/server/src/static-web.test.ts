import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, brotliDecompressSync, gzipSync } from "node:zlib";
import { tryServeStaticWeb } from "./static-web";

function createDist(): string {
  const distDir = mkdtempSync(join(tmpdir(), "nakama-static-web-"));
  mkdirSync(join(distDir, "assets"));
  writeFileSync(join(distDir, "index.html"), "<!doctype html>");
  writeFileSync(join(distDir, "manifest.webmanifest"), '{"name":"Nakama"}');
  writeFileSync(
    join(distDir, "sw.js"),
    "self.addEventListener('install', () => {});"
  );
  writeFileSync(join(distDir, "assets", "index-abc123.js"), "export {};");
  writeFileSync(join(distDir, "icon-192.png"), "png");

  return distDir;
}

function serve(distDir: string, pathname: string): Response {
  const response = tryServeStaticWeb(
    new Request(`http://localhost:4310${pathname}`),
    distDir
  );

  if (!response) {
    throw new Error(`no static response for ${pathname}`);
  }

  return response;
}

describe("tryServeStaticWeb", () => {
  test("keeps the service worker revalidated instead of browser-cached", () => {
    const distDir = createDist();
    const response = serve(distDir, "/sw.js");
    expect(response.headers.get("Content-Type")).toBe(
      "text/javascript; charset=utf-8"
    );
    expect(response.headers.get("Cache-Control")).toBe("no-cache");
  });

  test("serves file types outside the explicit content type table", async () => {
    const distDir = createDist();
    const filePath = join(distDir, "notes.txt");
    writeFileSync(filePath, "release notes");

    const response = serve(distDir, "/notes.txt");
    expect(response.headers.get("Content-Type")).toBe(Bun.file(filePath).type);
    expect(await response.text()).toBe("release notes");
  });

  test("keeps the app shell revalidated so a new build is picked up", () => {
    const distDir = createDist();
    expect(serve(distDir, "/").headers.get("Cache-Control")).toBe("no-cache");
    expect(serve(distDir, "/index.html").headers.get("Cache-Control")).toBe(
      "no-cache"
    );
    // SPA fallback for a client route.
    expect(serve(distDir, "/chat").headers.get("Cache-Control")).toBe(
      "no-cache"
    );
  });

  test("lets content-hashed assets be cached immutably", () => {
    const distDir = createDist();
    const response = serve(distDir, "/assets/index-abc123.js");
    expect(response.headers.get("Cache-Control")).toBe(
      "public, max-age=31536000, immutable"
    );
  });

  test("revalidates the manifest but caches unhashed icons for a day", () => {
    const distDir = createDist();
    expect(
      serve(distDir, "/manifest.webmanifest").headers.get("Cache-Control")
    ).toBe("no-cache");
    expect(serve(distDir, "/icon-192.png").headers.get("Cache-Control")).toBe(
      "public, max-age=86400"
    );
  });

  test("still answers HEAD with the same headers and no body", async () => {
    const distDir = createDist();

    const response = tryServeStaticWeb(
      new Request("http://localhost:4310/manifest.webmanifest", {
        method: "HEAD",
      }),
      distDir
    );

    expect(response?.headers.get("Content-Type")).toBe(
      "application/manifest+json; charset=utf-8"
    );
    expect(response?.headers.get("Cache-Control")).toBe("no-cache");
    expect(await response?.text()).toBe("");
  });

  test("sends the precompressed asset a client accepts", async () => {
    const distDir = createDist();
    const raw = "export const value = 1;".repeat(64);
    writeFileSync(join(distDir, "assets", "chunk-def456.js"), raw);
    writeFileSync(
      join(distDir, "assets", "chunk-def456.js.br"),
      brotliCompressSync(raw)
    );
    writeFileSync(join(distDir, "assets", "chunk-def456.js.gz"), gzipSync(raw));

    const response = tryServeStaticWeb(
      new Request("http://localhost:4310/assets/chunk-def456.js", {
        headers: { "Accept-Encoding": "br, gzip" },
      }),
      distDir
    );

    expect(response?.headers.get("Content-Encoding")).toBe("br");
    expect(response?.headers.get("Vary")).toBe("Accept-Encoding");
    expect(response?.headers.get("Cache-Control")).toBe(
      "public, max-age=31536000, immutable"
    );

    const decoded = brotliDecompressSync(
      Buffer.from(await response!.arrayBuffer())
    ).toString();

    expect(decoded).toBe(raw);
  });

  test("falls back to the identity asset when nothing is accepted", async () => {
    const distDir = createDist();
    const raw = "export const value = 1;".repeat(64);
    writeFileSync(join(distDir, "assets", "chunk-def456.js"), raw);
    writeFileSync(
      join(distDir, "assets", "chunk-def456.js.br"),
      brotliCompressSync(raw)
    );

    for (const acceptEncoding of [null, "identity", "br;q=0, gzip;q=0"]) {
      const response = tryServeStaticWeb(
        new Request("http://localhost:4310/assets/chunk-def456.js", {
          headers: acceptEncoding ? { "Accept-Encoding": acceptEncoding } : {},
        }),
        distDir
      );

      expect(response?.headers.get("Content-Encoding")).toBeNull();
      expect(response?.headers.get("Vary")).toBe("Accept-Encoding");
      expect(await response?.text()).toBe(raw);
    }
  });
});
