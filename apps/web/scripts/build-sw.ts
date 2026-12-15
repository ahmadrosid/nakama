/**
 * Bundles the service worker after `vite build`, stamping it with the build's
 * precache list so the worker ships the exact chunk names it must cache.
 */
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { zipSync } from "fflate";
import {
  buildVersion,
  precacheUrls,
  type ViteManifest,
} from "../src/lib/sw-precache";

/** Unhashed files the shell needs on a cold, offline start. */
const EXTRA_PRECACHE_URLS = ["/manifest.webmanifest", "/icons/icon-192-v2.png"];

const webRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

const distDir = join(webRoot, "dist");

const viteManifestPath = join(distDir, ".vite/manifest.json");

await typeCheckWorker();

const manifestFile = Bun.file(viteManifestPath);

if (!(await manifestFile.exists())) {
  console.error(
    `build-sw: ${viteManifestPath} is missing. Run \`vite build\` with \`build.manifest\` enabled first.`
  );
  process.exit(1);
}

// SAFETY: `vite build` writes this file from the configured manifest schema.
const manifest = (await manifestFile.json()) as ViteManifest;

const precache = precacheUrls(manifest, EXTRA_PRECACHE_URLS);

const version = buildVersion(precache);

const result = await Bun.build({
  define: {
    __SW_PRECACHE__: JSON.stringify(precache),
    __SW_VERSION__: JSON.stringify(version),
  },
  entrypoints: [join(webRoot, "sw/service-worker.ts")],
  format: "iife",
  minify: true,
  target: "browser",
});

if (!result.success) {
  for (const log of result.logs) {
    console.error(log);
  }

  process.exit(1);
}

const [bundle] = result.outputs;

if (!bundle) {
  console.error("build-sw: the bundler produced no output.");
  process.exit(1);
}

await Bun.write(join(distDir, "sw.js"), await bundle.text());

// Vite only writes the manifest so this script can read it; serving it would
// publish the chunk graph for no reason.
await rm(join(distDir, ".vite"), { force: true, recursive: true });

console.log(`build-sw: sw.js v${version} precaching ${precache.length} files.`);

async function typeCheckWorker(): Promise<void> {
  const check = Bun.spawn(
    ["bun", "x", "tsc", "-p", join(webRoot, "tsconfig.sw.json"), "--noEmit"],
    { cwd: webRoot, stderr: "inherit", stdout: "inherit" }
  );

  const exitCode = await check.exited;

  if (exitCode !== 0) {
    process.exit(exitCode);
  }
}

/** Text the server can send compressed; anything else is already compressed. */
const PRECOMPRESS_EXTENSIONS = new Set([
  ".css",
  ".html",
  ".js",
  ".json",
  ".svg",
  ".txt",
  ".webmanifest",
  ".xml",
]);

/** Below this, `Content-Encoding` costs more than it saves. */
const PRECOMPRESS_MIN_BYTES = 1024;

/**
 * Writes `.br` and `.gz` next to every text asset, so the server sends bytes
 * that are already compressed instead of spending CPU per request. The service
 * worker's precache list comes from the manifest, so these files are not
 * mistaken for build output.
 */
async function precompressDist(dir: string): Promise<void> {
  let raw = 0;
  let brotli = 0;
  let files = 0;

  for (const entry of await readdir(dir, { recursive: true })) {
    const filePath = join(dir, entry);
    const dot = filePath.lastIndexOf(".");

    if (dot === -1 || !PRECOMPRESS_EXTENSIONS.has(filePath.slice(dot))) {
      continue;
    }

    const bytes = await readFile(filePath);

    if (bytes.byteLength < PRECOMPRESS_MIN_BYTES) {
      continue;
    }

    const br = brotliCompressSync(bytes, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
    });

    await Promise.all([
      writeFile(`${filePath}.br`, br),
      writeFile(`${filePath}.gz`, gzipSync(bytes, { level: 9 })),
    ]);

    raw += bytes.byteLength;
    brotli += br.byteLength;
    files += 1;
  }

  if (files > 0) {
    console.log(
      `build-sw: precompressed ${files} files, ${(raw / 1024).toFixed(0)} KB -> ${(brotli / 1024).toFixed(0)} KB brotli.`
    );
  }
}

// Ship the unpacked Chrome extension independently of the retired plugin workspace.
const extensionDir = join(webRoot, "public/google-meet-extension");

const extensionFiles: Record<string, Uint8Array> = {};

await Promise.all(
  (await readdir(extensionDir)).map(async (file) => {
    extensionFiles[`google-meet-extension/${file}`] = await readFile(
      join(extensionDir, file)
    );
  })
);

await writeFile(
  join(distDir, "google-meet-extension.zip"),
  zipSync(extensionFiles)
);

await precompressDist(distDir);
