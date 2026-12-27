import { cp } from "node:fs/promises";
import { dirname, join } from "node:path";

const outdir = process.argv[2] ?? join(import.meta.dir, "dist");

const result = await Bun.build({
  entrypoints: [join(import.meta.dir, "src/index.ts")],
  external: [
    "link-preview-js",
    "jimp",
    "sharp",
    "qrcode-terminal",
    "@firecrawl/anydoc",
  ],
  outdir,
  target: "bun",
});

if (!result.success) {
  throw new AggregateError(result.logs, "WhatsApp worker build failed");
}

// baileys-core reads its wasm files beside the bundle at startup, and the image
// has no node_modules copy. Resolve through Baileys to get the version it uses.
const baileys = Bun.resolveSync("@whiskeysockets/baileys", import.meta.dir);

const core = Bun.resolveSync("baileys-core", dirname(baileys));

await cp(join(dirname(core), "wasm"), join(outdir, "wasm"), {
  recursive: true,
});
