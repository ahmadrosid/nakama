import { afterEach, describe, expect, mock, test } from "bun:test";
import { asTestFetch } from "../channel-test-helpers";

// Node's dns/promises must be stubbed BEFORE web-fetch is imported, so register
// the mock at module-eval time and load web-fetch dynamically afterwards.
mock.module("node:dns/promises", () => ({
  lookup: (hostname: string) => {
    if (hostname === "stalled.test") {
      return new Promise(() => {});
    }

    if (hostname === "localhost") {
      return Promise.resolve([{ address: "127.0.0.1" }]);
    }

    if (hostname === "github-pages.test") {
      return Promise.resolve([
        { address: "185.199.111.153" },
        { address: "fd00:aa:bb:2250::b9c7:6f99" },
      ]);
    }

    if (hostname === "dual.test") {
      // Two public records, IPv6 first — the shape most real names have.
      return Promise.resolve([
        { address: "2606:4700:20::681a:58a" },
        { address: "185.199.111.153" },
      ]);
    }

    if (hostname === "private-alias.test") {
      return Promise.resolve([{ address: "fd00:aa:bb:2250::0a00:0001" }]);
    }

    // Any other hostname "resolves" to a public example.com address.
    return Promise.resolve([{ address: "93.184.216.34" }]);
  },
}));

const webFetchModule = await import("./web-fetch");

const {
  convertHtmlToMarkdown,
  fetchRemoteImage,
  webFetchInputSchema,
  webFetchTool,
} = webFetchModule;

import type { ToolContext } from "../contract";

const CTX: ToolContext = {};

const originalFetch = globalThis.fetch;

function stubFetch(
  impl: (req: Request | string | URL, init?: RequestInit) => Promise<Response>
): void {
  const testFetch = mock(impl);

  globalThis.fetch = asTestFetch(testFetch);
}

function htmlResponse(
  html: string,
  status = 200,
  contentType = "text/html; charset=utf-8"
): Response {
  return new Response(html, {
    headers: { "content-type": contentType },
    status,
  });
}

function jsonResponse(body: string, status = 200): Response {
  return new Response(body, {
    headers: { "content-type": "application/json" },
    status,
  });
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  mock.restore();
});

describe("web_fetch input schema", () => {
  test("accepts a valid http(s) url with optional raw", () => {
    expect(webFetchInputSchema.parse({ url: "https://example.com" })).toEqual({
      url: "https://example.com",
    });
    expect(
      webFetchInputSchema.parse({ raw: true, url: "http://x.io/a" })
    ).toEqual({
      raw: true,
      url: "http://x.io/a",
    });
    expect(
      webFetchInputSchema.parse({
        imageMetadata: true,
        url: "https://example.com",
      })
    ).toEqual({ imageMetadata: true, url: "https://example.com" });
  });

  test("rejects empty url, non-http schemes, unknown keys, and non-boolean raw", () => {
    expect(() => webFetchInputSchema.parse({})).toThrow();
    expect(() => webFetchInputSchema.parse({ url: "" })).toThrow();
    expect(() =>
      webFetchInputSchema.parse({ url: "file:///etc/passwd" })
    ).toThrow();
    expect(() =>
      webFetchInputSchema.parse({ extra: 1, url: "https://example.com" })
    ).toThrow();
    expect(() =>
      webFetchInputSchema.parse({ raw: "true", url: "https://x" })
    ).toThrow();
  });
});

describe("web_fetch tool validation errors", () => {
  test("throws on missing url, non-http url, and unknown keys", async () => {
    // SAFETY: This call deliberately supplies invalid input to test runtime validation.
    await expect(webFetchTool.run({} as never, CTX)).rejects.toThrow(
      /invalid parameter at url/
    );
    await expect(
      webFetchTool.run({ url: "file:///etc/passwd" }, CTX)
    ).rejects.toThrow(/http: or https:/);
    await expect(
      // SAFETY: This call deliberately supplies an unknown key to test runtime validation.
      webFetchTool.run({ extra: 1, url: "https://example.com" } as never, CTX)
    ).rejects.toThrow(/Unrecognized key/);
  });
});

describe("web_fetch SSRF guard", () => {
  test("rejects private and reserved IP literals", async () => {
    stubFetch(async () => htmlResponse("<p>must not fetch</p>"));

    const blocked = [
      "http://127.0.0.1/",
      "http://127.1.2.3/",
      "http://10.0.0.1/",
      "http://172.16.0.1/",
      "http://172.31.255.255/",
      "http://192.168.1.1/",
      "http://100.64.0.1/",
      "http://100.127.255.254/",
      "http://169.254.169.254/",
      "http://224.0.0.1/",
      "http://239.255.255.255/",
      "http://240.0.0.1/",
      "http://[::1]/",
      "http://[2001::1]/",
      "http://[2001:db8::1]/",
      "http://[::192.0.2.1]/",
    ];

    for (const url of blocked) {
      await expect(webFetchTool.run({ url }, CTX)).rejects.toThrow(
        /private or reserved/
      );
    }
  });

  test("allows IPv6 literals adjacent to blocked ranges", async () => {
    stubFetch(async () => htmlResponse("<p>ok</p>"));

    for (const host of ["2001:200::1", "2001:db7:ffff::1", "2001:db9::1"]) {
      const out = await webFetchTool.run({ url: `http://[${host}]/` }, CTX);
      expect(out.status).toBe(200);
    }
  });

  test("rejects localhost hostname (resolves to loopback)", async () => {
    await expect(
      webFetchTool.run({ url: "http://localhost/" }, CTX)
    ).rejects.toThrow(/resolves to private address/);
  });

  test("allows hostnames with at least one public address", async () => {
    let fetchInit: RequestInit | undefined;
    stubFetch(async (_input, init) => {
      fetchInit = init;

      return htmlResponse("<p>ok</p>");
    });

    const out = await webFetchTool.run(
      { url: "https://github-pages.test/" },
      CTX
    );

    expect(out.status).toBe(200);
    expect(out.content).toContain("ok");
    // SAFETY: The test fetch captures the idleTimeout field Bun adds to its request init.
    expect(
      (fetchInit as RequestInit & { idleTimeout?: number }).idleTimeout
    ).toBe(0);
  });

  test("allows public IPv4 adjacent to blocked ranges", async () => {
    stubFetch(async () => htmlResponse("<p>ok</p>"));

    // Just outside CGNAT / RFC1918 / multicast — must still fetch.
    for (const host of [
      "100.63.255.255",
      "100.128.0.1",
      "172.15.0.1",
      "172.32.0.1",
      "223.255.255.255",
    ]) {
      const out = await webFetchTool.run({ url: `http://${host}/` }, CTX);
      expect(out.status).toBe(200);
    }
  });

  test("rejects hostnames with only private addresses", async () => {
    await expect(
      webFetchTool.run({ url: "https://private-alias.test/" }, CTX)
    ).rejects.toThrow(/resolves to private address/);
  });
});

describe("web_fetch pins the address it verified", () => {
  test("connects to the resolved address, not the hostname", async () => {
    const inputs: string[] = [];
    stubFetch(async (input) => {
      inputs.push(String(input));

      return htmlResponse("<p>ok</p>");
    });

    await webFetchTool.run({ url: "https://github-pages.test/page" }, CTX);

    // 185.199.111.153 is what the stubbed resolver returned for that name.
    expect(inputs).toEqual(["https://185.199.111.153/page"]);
  });

  test("sends the hostname as Host and as the TLS server name", async () => {
    let init: (RequestInit & { tls?: { serverName: string } }) | undefined;
    stubFetch(async (_input, requestInit) => {
      // SAFETY: This test inspects Bun's TLS override on the captured request.
      init = requestInit as typeof init;

      return htmlResponse("<p>ok</p>");
    });

    await webFetchTool.run({ url: "https://github-pages.test/" }, CTX);

    const headers = new Headers(init?.headers);
    expect(headers.get("host")).toBe("github-pages.test");
    expect(init?.tls?.serverName).toBe("github-pages.test");
  });

  test("leaves the TLS override off for plain http", async () => {
    let init: (RequestInit & { tls?: { serverName: string } }) | undefined;
    stubFetch(async (_input, requestInit) => {
      // SAFETY: This test inspects Bun's TLS override on the captured request.
      init = requestInit as typeof init;

      return htmlResponse("<p>ok</p>");
    });

    await webFetchTool.run({ url: "http://github-pages.test/" }, CTX);

    expect(init?.tls).toBeUndefined();
  });

  test("keeps IPv6 literals bracketed when pinning", async () => {
    const inputs: string[] = [];
    stubFetch(async (input) => {
      inputs.push(String(input));

      return htmlResponse("<p>ok</p>");
    });

    await webFetchTool.run({ url: "https://[2606:4700::1111]/p" }, CTX);

    expect(inputs).toEqual(["https://[2606:4700::1111]/p"]);
  });

  test("falls back to the next public address when the first refuses", async () => {
    const inputs: string[] = [];
    stubFetch(async (input) => {
      inputs.push(String(input));

      if (inputs.length === 1) {
        throw new Error("connect ECONNREFUSED");
      }

      return htmlResponse("<p>ok</p>");
    });

    const out = await webFetchTool.run({ url: "https://dual.test/" }, CTX);

    expect(out.status).toBe(200);
    expect(inputs).toEqual([
      "https://[2606:4700:20::681a:58a]/",
      "https://185.199.111.153/",
    ]);
  });

  test("re-pins each redirect hop and still reports the logical url", async () => {
    const inputs: string[] = [];
    const hosts: string[] = [];
    stubFetch(async (input, requestInit) => {
      const headers = new Headers(requestInit?.headers);
      inputs.push(String(input));
      hosts.push(headers.get("host") ?? "");

      if (inputs.length === 1) {
        return new Response(null, {
          headers: { location: "https://github-pages.test/fin" },
          status: 302,
        });
      }

      return htmlResponse("<p>final</p>");
    });

    const out = await webFetchTool.run(
      { url: "https://start.example.com/" },
      CTX
    );

    // Hop 1 uses the fallback address, hop 2 the github-pages one.
    expect(inputs).toEqual([
      "https://93.184.216.34/",
      "https://185.199.111.153/fin",
    ]);
    expect(hosts).toEqual(["start.example.com", "github-pages.test"]);
    expect(out.finalUrl).toBe("https://github-pages.test/fin");
  });
});

describe("web_fetch happy path", () => {
  test("converts HTML to Markdown and returns metadata", async () => {
    let requests = 0;
    stubFetch(async () => {
      requests += 1;

      return htmlResponse("<h1>Title</h1><p>Hello <b>world</b></p>");
    });

    const out = await webFetchTool.run({ url: "https://example.com" }, CTX);

    expect(out.status).toBe(200);
    expect(out.contentType).toContain("text/html");
    expect(out.url).toBe("https://example.com/");
    expect(out.finalUrl).toBe("https://example.com/");
    expect(out.bytes).toBeGreaterThan(0);
    expect(out.content).toContain("# Title");
    expect(out.content).toContain("**world**");
    expect(out.imageUrl).toBeUndefined();
    expect(out.images).toBeUndefined();
    expect(requests).toBe(1); // The default path never fetches robots or images.
  });

  test("returns only a same-site HTTPS og:image sourced from the fetched school page", async () => {
    const page = "https://chatswood-h.schools.nsw.gov.au/";
    const requests: string[] = [];
    stubFetch(async (input) => {
      requests.push(String(input));

      if (String(input).endsWith("/robots.txt")) {
        return new Response("User-agent: *\nDisallow: /private/", {
          headers: { "content-type": "text/plain" },
        });
      }

      if (String(input).includes("/media_school.jpg")) {
        return new Response(Buffer.from("ffd8ff00", "hex"), {
          headers: { "content-type": "image/jpeg" },
        });
      }

      return htmlResponse(`<!doctype html><html><head>
        <title>Chatswood High School</title>
        <meta content="https://chatswood-h.schools.nsw.gov.au/media_school.jpg?width=1200&#x26;format=pjpg" property="og:image">
      </head><body><h1>Chatswood High School</h1></body></html>`);
    });

    const out = await webFetchTool.run({ imageMetadata: true, url: page }, CTX);
    expect(out.finalUrl).toBe(page);
    expect(out.imageUrl).toBe(
      "https://chatswood-h.schools.nsw.gov.au/media_school.jpg?width=1200&format=pjpg"
    );
    expect(out.images).toEqual([{ data: "/9j/AA==", mediaType: "image/jpeg" }]);
    expect(requests.map((request) => new URL(request).pathname)).toEqual([
      "/robots.txt",
      "/",
      "/media_school.jpg",
    ]);
  });

  test("returns no image for pages without suitable same-site image metadata", async () => {
    for (const meta of [
      "",
      '<meta property="og:image" content="https://other.example.com/photo.jpg">',
      '<meta property="og:image" content="http://chatswood-h.schools.nsw.gov.au/photo.jpg">',
      '<meta property="og:image" content="https://chatswood-h.schools.nsw.gov.au/logo.svg">',
      '<meta property="og:image" content="https://chatswood-h.schools.nsw.gov.au:8443/photo.jpg">',
    ]) {
      stubFetch(async (input) =>
        String(input).endsWith("/robots.txt")
          ? new Response("User-agent: *\nAllow: /", {
              headers: { "content-type": "text/plain" },
            })
          : htmlResponse(`<html><head>${meta}</head><body>School</body></html>`)
      );

      const out = await webFetchTool.run(
        {
          imageMetadata: true,
          url: "https://chatswood-h.schools.nsw.gov.au/",
        },
        CTX
      );

      expect(out.imageUrl).toBeNull();
      expect(out.images).toBeUndefined();
    }
  });

  test("does not trust image metadata after a redirect to an unrelated site", async () => {
    let requests = 0;
    stubFetch(async (input) => {
      requests += 1;

      return String(input).endsWith("/robots.txt")
        ? new Response("User-agent: *\nAllow: /", {
            headers: { "content-type": "text/plain" },
          })
        : new Response(null, {
            headers: { location: "https://other.example.com/" },
            status: 302,
          });
    });
    await expect(
      webFetchTool.run(
        {
          imageMetadata: true,
          url: "https://chatswood-h.schools.nsw.gov.au/",
        },
        CTX
      )
    ).rejects.toThrow();
    expect(requests).toBe(2); // No request to an unvetted redirect host.
  });

  test("robots denial prevents fetching the page or its declared image", async () => {
    const requests: string[] = [];
    stubFetch(async (input) => {
      requests.push(String(input));

      return new Response("User-agent: *\nDisallow: /", {
        headers: { "content-type": "text/plain" },
      });
    });
    await expect(
      webFetchTool.run(
        { imageMetadata: true, url: "https://example.com/" },
        CTX
      )
    ).rejects.toThrow();
    expect(requests.map((request) => new URL(request).pathname)).toEqual([
      "/robots.txt",
    ]);
  });

  test("a missing robots.txt permits reading the page", async () => {
    const requests: string[] = [];
    stubFetch(async (input) => {
      const path = new URL(String(input)).pathname;
      requests.push(path);

      return path === "/robots.txt"
        ? new Response(null, { status: 404 })
        : htmlResponse("<h1>School with no image</h1>");
    });

    const out = await webFetchTool.run(
      { imageMetadata: true, url: "https://example.com/" },
      CTX
    );

    expect(out.imageUrl).toBeNull();
    expect(requests).toEqual(["/robots.txt", "/"]);
  });

  test("unavailable or invalid robots policy fails closed before fetching a page", async () => {
    for (const robotsResponse of [
      new Response("failure", { status: 503 }),
      htmlResponse("<html>not robots.txt</html>"),
      new Response(null, {
        headers: { location: "https://other.example.com/robots.txt" },
        status: 302,
      }),
    ]) {
      const requests: string[] = [];
      stubFetch(async (input) => {
        requests.push(new URL(String(input)).pathname);

        return robotsResponse;
      });
      await expect(
        webFetchTool.run(
          { imageMetadata: true, url: "https://example.com/" },
          CTX
        )
      ).rejects.toThrow();
      expect(requests).toEqual(["/robots.txt"]);
    }
  });

  test("robots denial and inaccessible images return null without trusting og:image", async () => {
    const page = "https://example.com/";

    for (const imageResponse of [
      null,
      new Response("unavailable", { status: 404 }),
      new Response("<html>not an image</html>", {
        headers: { "content-type": "image/jpeg" },
      }),
      new Response(null, {
        headers: { location: "https://another.example.com/pic.jpg" },
        status: 302,
      }),
    ]) {
      const requests: string[] = [];
      stubFetch(async (input) => {
        const path = new URL(String(input)).pathname;
        requests.push(path);

        if (path === "/robots.txt") {
          return new Response(
            `User-agent: *\n${imageResponse ? "Allow: /" : "Disallow: /*.jpg$"}`,
            { headers: { "content-type": "text/plain" } }
          );
        }

        if (path === "/") {
          return htmlResponse(
            '<meta property="og:image" content="https://example.com/pic.jpg">'
          );
        }

        return imageResponse ?? new Response("unexpected image request");
      });

      const out = await webFetchTool.run(
        { imageMetadata: true, url: page },
        CTX
      );

      expect(out.imageUrl).toBeNull();
      expect(out.images).toBeUndefined();
      expect(requests).toEqual(
        imageResponse ? ["/robots.txt", "/", "/pic.jpg"] : ["/robots.txt", "/"]
      );
    }
  });

  test("an og:image that redirects is not a direct image URL", async () => {
    const requests: string[] = [];
    stubFetch(async (input) => {
      const path = new URL(String(input)).pathname;
      requests.push(path);

      if (path === "/robots.txt") {
        return new Response("User-agent: *\nAllow: /", {
          headers: { "content-type": "text/plain" },
        });
      }

      if (path === "/") {
        return htmlResponse(
          '<meta property="og:image" content="https://example.com/photo.jpg">'
        );
      }

      return path === "/photo.jpg"
        ? new Response(null, {
            headers: { location: "https://example.com/final.jpg" },
            status: 302,
          })
        : new Response(Buffer.from("ffd8ff00", "hex"), {
            headers: { "content-type": "image/jpeg" },
          });
    });

    const out = await webFetchTool.run(
      { imageMetadata: true, url: "https://example.com/" },
      CTX
    );

    expect(out.imageUrl).toBeNull();
    expect(requests).toEqual(["/robots.txt", "/", "/photo.jpg"]);
  });

  test("respects raw=true (no markdown conversion)", async () => {
    const html = "<h1>Title</h1>";
    stubFetch(async () => htmlResponse(html));

    const out = await webFetchTool.run(
      { raw: true, url: "https://example.com" },
      CTX
    );

    expect(out.content).toBe(html);
    expect(out.content).not.toContain("# Title");
  });

  test("returns raw body for non-HTML content type", async () => {
    const json = '{"ok":true}';
    stubFetch(async () => jsonResponse(json));

    const out = await webFetchTool.run(
      { url: "https://api.example.com/v1" },
      CTX
    );

    expect(out.contentType).toContain("application/json");
    expect(out.content).toBe(json);
  });

  test("ends a running fetch when the turn is stopped", async () => {
    stubFetch(
      (_req, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason)
          );
        })
    );

    const turn = new AbortController();
    const reason = new Error("turn stopped");

    const run = webFetchTool.run(
      { url: "https://slow.test/" },
      { signal: turn.signal }
    );

    setTimeout(() => turn.abort(reason), 20);

    await expect(run).rejects.toBe(reason);
  });

  test("throws on non-2xx response", async () => {
    stubFetch(async () => htmlResponse("<h1>Not Found</h1>", 404));

    await expect(
      webFetchTool.run({ url: "https://example.com/missing" }, CTX)
    ).rejects.toThrow(/HTTP 404/);
  });

  test("rejects redirect to a private address", async () => {
    stubFetch(
      async () =>
        new Response(null, {
          headers: { location: "http://127.0.0.1/" },
          status: 301,
        })
    );

    await expect(
      webFetchTool.run({ url: "https://example.com/" }, CTX)
    ).rejects.toThrow(/private or reserved/);
  });
});

describe("convertHtmlToMarkdown", () => {
  test("keeps the text after an unclosed comment", async () => {
    const md = await convertHtmlToMarkdown(
      "<p>Intro</p><!-- a --><p>Kept</p><p>a <!-- b</p><p>Tail text</p>"
    );

    expect(md).toContain("Intro");
    expect(md).toContain("Kept");
    expect(md).not.toContain(" a ");
    expect(md).toContain("Tail text");
  });

  test("removes framework comment noise", async () => {
    const md = await convertHtmlToMarkdown(`
      <!--[-->
      <nav><!--]--><a href="#content">Skip to content</a><!--[--></nav>
      <!---->
      <!--[--><main id="content"><h1>Nakama</h1><p>Self-hosted AI agents</p></main><!--]-->
    `);

    expect(md).not.toContain("<!--[-->");
    expect(md).not.toContain("<!--]-->");
    expect(md).not.toContain("<!---->");
    expect(md).toContain("[Skip to content](#content)");
    expect(md).toContain("# Nakama");
    expect(md).toContain("Self-hosted AI agents");
  });
});

describe("web_fetch content cap", () => {
  // Same shape as truncateComposioToolResult: the marker is inside the budget,
  // so a capped result is exactly CAP characters and never one more.
  const CAP = 16_000;
  const MARKER = "\n...[truncated]";

  test("leaves a small body whole", async () => {
    stubFetch(async () => htmlResponse("<h1>Short</h1><p>Body.</p>"));

    const out = await webFetchTool.run({ url: "https://example.com" }, CTX);

    expect(out.truncated).toBe(false);
    expect(out.content).toContain("# Short");
    expect(out.content).not.toContain(MARKER);
  });

  test("caps a long body and reports the original size", async () => {
    // Long enough that the markdown is still over the cap after conversion.
    const paragraphs = "<p>lorem ipsum dolor sit amet</p>".repeat(4000);
    stubFetch(async () => htmlResponse(`<h1>Long</h1>${paragraphs}`));

    const out = await webFetchTool.run({ url: "https://example.com" }, CTX);

    expect(out.truncated).toBe(true);
    expect(out.content.length).toBe(CAP);
    expect(out.content.endsWith(MARKER)).toBe(true);
    expect(out.content).toContain("# Long");
    expect(out.bytes).toBeGreaterThan(CAP);
  });

  test("caps a raw body too, since raw skips conversion entirely", async () => {
    const html = `<div>${"x".repeat(50_000)}</div>`;
    stubFetch(async () => htmlResponse(html));

    const out = await webFetchTool.run(
      { raw: true, url: "https://example.com" },
      CTX
    );

    expect(out.truncated).toBe(true);
    expect(out.content.length).toBe(CAP);
    expect(out.content.endsWith(MARKER)).toBe(true);
  });

  test("does not cut an emoji in half at the cap", async () => {
    // "<div>x" puts a high surrogate exactly at the last kept index.
    const html = `<div>x${"😀".repeat(20_000)}</div>`;
    stubFetch(async () => htmlResponse(html));

    const out = await webFetchTool.run(
      { raw: true, url: "https://example.com" },
      CTX
    );

    expect(out.truncated).toBe(true);
    expect(out.content.endsWith(MARKER)).toBe(true);
    expect(out.content.isWellFormed()).toBe(true);
  });

  test.each(["🇮🇩", "👨‍👩‍👧"])(
    "does not cut %s in half at the cap",
    async (emoji) => {
      for (let pad = 0; pad < emoji.length; pad++) {
        const html = `<div>${"y".repeat(pad)}${emoji.repeat(CAP)}</div>`;
        stubFetch(async () => htmlResponse(html));

        const out = await webFetchTool.run(
          { raw: true, url: "https://example.com" },
          CTX
        );

        const kept = out.content.slice("<div>".length + pad, -MARKER.length);

        expect(out.truncated).toBe(true);
        expect(kept.length % emoji.length).toBe(0);
        expect(kept.replaceAll(emoji, "")).toBe("");
      }
    }
  );
});

describe("remote chat images", () => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1cAAAAASUVORK5CYII=",
    "base64"
  );

  const image = () =>
    new Response(png, { headers: { "Content-Type": "image/png" } });

  const load = (url = "https://github-pages.test/image.png") =>
    fetchRemoteImage(url, AbortSignal.timeout(1000));

  test("preserves binary bytes and pins every hop without forwarding credentials", async () => {
    const inputs: string[] = [];
    const headers: Headers[] = [];
    stubFetch(async (input, init) => {
      inputs.push(String(input));
      headers.push(new Headers(init?.headers));

      return inputs.length === 1
        ? new Response(null, {
            headers: { location: "https://other.test/final" },
            status: 302,
          })
        : image();
    });
    const result = await load();
    expect(result.bytes).toEqual(png);
    expect(result.contentType).toBe("image/png");
    expect(inputs).toEqual([
      "https://185.199.111.153/image.png",
      "https://93.184.216.34/final",
    ]);
    expect(headers.map((h) => h.get("host"))).toEqual([
      "github-pages.test",
      "other.test",
    ]);

    for (const h of headers) {
      expect(h.has("cookie")).toBe(false);
      expect(h.has("authorization")).toBe(false);
      expect(h.has("referer")).toBe(false);
    }
  });

  test("blocks unsafe URLs before fetching, including redirect targets", async () => {
    const blocked = [
      "http://example.com/image.png",
      "https://user:pass@example.com/image.png",
      "https://example.com:8443/image.png",
      "https://127.0.0.1/",
      "https://169.254.169.254/",
      "https://localhost/",
      "https://private-alias.test/",
      "https://[::ffff:127.0.0.1]/",
      "https://[64:ff9b:1::a00:1]/",
      "https://[2002:7f00:1::]/",
      "https://[ff02::1]/",
      "https://198.51.100.1/",
      "https://[100::1]/",
      "https://[100:0:0:1::1]/",
      "https://[3fff:fff:ffff:ffff:ffff:ffff:ffff:ffff]/",
      "https://[5f00:ffff:ffff:ffff:ffff:ffff:ffff:ffff]/",
      "file:///image.png",
    ];

    for (const target of blocked) {
      let calls = 0;
      stubFetch(async () => {
        calls++;

        return image();
      });
      await expect(load(target)).rejects.toThrow();
      expect(calls).toBe(0);
      stubFetch(async () => {
        calls++;

        return new Response(null, {
          headers: { location: target },
          status: 302,
        });
      });
      await expect(load()).rejects.toThrow();
      expect(calls).toBe(1);
    }
  });

  test("rejects HTML, SVG, a false image MIME type, and upstream errors", async () => {
    for (const response of [
      htmlResponse("<html>error</html>"),
      new Response("<svg/>", { headers: { "content-type": "image/svg+xml" } }),
      new Response("<html>error</html>", {
        headers: { "content-type": "image/png" },
      }),
      new Response(png, { headers: { "content-type": "image/jpeg" } }),
      new Response(png, {
        headers: { "content-type": "image/png" },
        status: 404,
      }),
    ]) {
      stubFetch(async () => response);
      await expect(load()).rejects.toThrow();
    }
  });

  test("aborts stalled DNS and does not make an upstream request", async () => {
    const upstream = mock(async () => image());
    stubFetch(upstream);
    await expect(
      fetchRemoteImage(
        "https://stalled.test/image.png",
        AbortSignal.timeout(10)
      )
    ).rejects.toThrow();
    expect(upstream).not.toHaveBeenCalled();
  });

  test("enforces the byte limit with and without Content-Length and cancels oversized streams", async () => {
    const limit = 5 * 1024 * 1024;

    for (const size of [limit, limit + 1]) {
      for (const declared of [false, true]) {
        let cancelled = false;
        const body = Buffer.alloc(size);
        png.copy(body);
        const headers = new Headers({ "content-type": "image/png" });

        if (declared) {
          headers.set("content-length", String(size));
        }

        stubFetch(
          async () =>
            new Response(
              new ReadableStream({
                cancel() {
                  cancelled = true;
                },
                start(controller) {
                  controller.enqueue(body);

                  if (size === limit) {
                    controller.close();
                  }
                },
              }),
              { headers }
            )
        );

        if (size === limit) {
          expect((await load()).bytes.length).toBe(limit);
        } else {
          await expect(load()).rejects.toThrow();
          expect(cancelled).toBe(true);
        }
      }
    }
  });
});
