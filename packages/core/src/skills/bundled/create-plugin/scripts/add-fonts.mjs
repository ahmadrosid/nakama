// Put Google Fonts inside a plugin draft, so its page loads nothing from the
// network.
// Usage (from the profile workspace): bun add-fonts.mjs <plugin-id> "<link>"
import { stat, writeFile } from "node:fs/promises";
import path from "node:path";

const TIMEOUT_MS = 20_000;

const MAX_BYTES = 1_000_000;

// Google serves small woff2 files, split by alphabet, only to a browser.
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

async function download(link, host, get) {
  const url = new URL(link);

  if (url.protocol !== "https:" || url.hostname !== host) {
    throw new Error(`${link} is not a https://${host} link`);
  }

  const response = await get(url.href, {
    headers: { "User-Agent": USER_AGENT },
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`${url.href} answered ${response.status}`);
  }

  const chunks = [];
  let bytes = 0;

  for await (const chunk of response.body) {
    bytes += chunk.length;

    if (bytes > MAX_BYTES) {
      throw new Error(`${url.href} is over 1 MB`);
    }

    chunks.push(chunk);
  }

  return Buffer.concat(chunks);
}

/** The @font-face rules of a Google Fonts link, with the font files inside. */
export async function inlineFonts(link, get = fetch) {
  const sheet = await download(
    link.replaceAll("&amp;", "&"),
    "fonts.googleapis.com",
    get
  );

  // One variable font file serves several weights; keep it once.
  const faces = new Map();

  for (const [, subset, body] of sheet
    .toString()
    .matchAll(/\/\* (\S+) \*\/\s*@font-face\s*\{([^}]*)\}/g)) {
    const read = (name) => body.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1];
    const file = body.match(/url\(([^)]+)\)/)?.[1];

    if (subset !== "latin" || !file) {
      continue;
    }

    const face = faces.get(file) ?? {
      family: read("font-family"),
      style: read("font-style"),
      weights: [],
    };

    face.weights.push(...read("font-weight").split(" ").map(Number));
    faces.set(file, face);
  }

  if (!faces.size) {
    throw new Error("The link has no Latin fonts");
  }

  const rules = [];
  let bytes = 0;

  for (const [file, { family, style, weights }] of faces) {
    const font = await download(file, "fonts.gstatic.com", get);
    bytes += font.length;

    if (bytes > MAX_BYTES) {
      throw new Error("The fonts are over 1 MB; ask for fewer weights");
    }

    const low = Math.min(...weights);
    const high = Math.max(...weights);

    rules.push(`@font-face {
  font-family: ${family};
  font-style: ${style};
  font-weight: ${low === high ? low : `${low} ${high}`};
  font-display: swap;
  src: url(data:font/woff2;base64,${font.toString("base64")}) format("woff2");
}
`);
  }

  return rules.join("\n");
}

if (import.meta.main) {
  const [id, link] = process.argv.slice(2);
  const src = path.resolve("plugin-drafts", id ?? "", "src");

  try {
    if (!(/^[a-z][a-z0-9-]*$/.test(id ?? "") && link)) {
      throw new Error('Usage: bun add-fonts.mjs <plugin-id> "<link>"');
    }

    await stat(src);
    await writeFile(path.join(src, "fonts.css"), await inlineFonts(link));
    console.log(`Wrote plugin-drafts/${id}/src/fonts.css. Do not read it. In src/ui.jsx:
import fonts from "./fonts.css" with { type: "text" };
and, in apply: ctx.styles(fonts + css);`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
