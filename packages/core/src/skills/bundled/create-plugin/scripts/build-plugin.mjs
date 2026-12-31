// Build a plugin draft and check it before submit_plugin_draft.
// Usage (from the profile workspace): bun build-plugin.mjs <plugin-id> [--design]
// --design skips the style rules, for a page that follows the user's design.
/* oxlint-disable anti-slop/no-runtime-typeof -- Manifest parse boundary; the installed script cannot import zod. */
import { readdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { lineOf, lintClasses, lintCss, lintPage } from "./lint-page.mjs";

const PLUGIN_ID = /^[a-z][a-z0-9-]*$/;

const KEY = /^[a-z][a-z0-9_-]*$/;

const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

export const OFFICIAL_IDS = new Set([
  "data-view",
  "google-meet",
  "supermemory",
  "workflows",
]);

const ICON_MAX_BYTES = 1024 * 1024;

// The host reads only these folders of a draft, and images beside the manifest.
const DRAFT_FOLDERS = new Set([
  "actions",
  "assets",
  "migrations",
  "skills",
  "src",
  "ui",
  "workers",
]);

const SCHEMA_KEYWORDS = new Set([
  "additionalProperties",
  "enum",
  "exclusiveMaximum",
  "exclusiveMinimum",
  "items",
  "maxItems",
  "maximum",
  "maxLength",
  "minItems",
  "minimum",
  "minLength",
  "properties",
  "required",
  "type",
]);

const SCHEMA_TYPES = new Set([
  "array",
  "boolean",
  "integer",
  "null",
  "number",
  "object",
  "string",
]);

// Example action text the templates ship; a draft with it is unfinished.
const EXAMPLE_ACTION =
  /^(Greet a person by name|List recent events|Read the dashboard numbers)\.$/;

function isText(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** [index, item] pairs of a manifest list; reports a non-array or non-object entry. */
function entriesOf(value, where, problems = []) {
  if (value === undefined) {
    return [];
  }

  if (!Array.isArray(value)) {
    problems.push(`${where}: must be an array`);

    return [];
  }

  return [...value.entries()].filter(([index, item]) => {
    if (!isObject(item)) {
      problems.push(`${where}[${index}]: must be an object`);
    }

    return isObject(item);
  });
}

function isRelative(value) {
  return (
    isText(value) &&
    !(value.startsWith("/") || value.includes("\\") || value.includes(":")) &&
    value.split("/").every((part) => part && part !== "." && part !== "..")
  );
}

function isIconFile(value) {
  return isRelative(value) && /\.(jpe?g|png|svg|webp)$/i.test(value);
}

function isHttpsUrl(value) {
  return (
    typeof value === "string" &&
    value.length <= 2048 &&
    URL.canParse(value) &&
    new URL(value).protocol === "https:"
  );
}

function checkSchema(schema, where, problems) {
  if (!isObject(schema)) {
    problems.push(`${where}: must be an object`);

    return;
  }

  for (const [keyword, value] of Object.entries(schema)) {
    if (!SCHEMA_KEYWORDS.has(keyword)) {
      problems.push(
        `${where}.${keyword}: not supported. Remove it; describe inputs in the action description and apply defaults in run()`
      );
      continue;
    }

    if (keyword === "properties") {
      if (!isObject(value)) {
        problems.push(`${where}.properties: must be an object`);
        continue;
      }

      for (const [name, child] of Object.entries(value)) {
        checkSchema(child, `${where}.properties.${name}`, problems);
      }
    } else if (keyword === "items") {
      checkSchema(value, `${where}.items`, problems);
    } else if (keyword === "additionalProperties") {
      if (typeof value !== "boolean") {
        checkSchema(value, `${where}.additionalProperties`, problems);
      }
    } else if (keyword === "type") {
      const types = Array.isArray(value) ? value : [value];

      if (!(types.length && types.every((type) => SCHEMA_TYPES.has(type)))) {
        problems.push(`${where}.type: unknown type ${JSON.stringify(value)}`);
      }
    } else if (keyword === "required") {
      // An empty list is valid: every input is optional.
      const names =
        Array.isArray(value) && value.every((name) => typeof name === "string");

      if (!names) {
        problems.push(`${where}.required: must be an array of names`);
      }
    } else if (keyword === "enum") {
      if (!(Array.isArray(value) && value.length)) {
        problems.push(`${where}.enum: must be a non-empty array`);
      }
    } else if (typeof value !== "number" || !Number.isFinite(value)) {
      problems.push(`${where}.${keyword}: must be a number`);
    }
  }
}

function checkKeys(entries, where, problems) {
  const seen = new Set();

  for (const [index, item] of entries) {
    if (!(isText(item.key) && KEY.test(item.key))) {
      problems.push(
        `${where}[${index}].key: use lowercase letters, digits, - or _`
      );
    } else if (seen.has(item.key)) {
      problems.push(`${where}[${index}].key: duplicate "${item.key}"`);
    }

    seen.add(item.key);
  }
}

/** Every problem the host would reject at submit, in plain words. */
export function checkManifest(manifest, packageJson, draftId) {
  const problems = [];
  const m = manifest;

  if (m.apiVersion !== 1) {
    problems.push("apiVersion: must be 1");
  }

  if (m.id !== draftId) {
    problems.push(`id: must be "${draftId}", the draft folder name`);
  } else if (!PLUGIN_ID.test(m.id) || OFFICIAL_IDS.has(m.id)) {
    problems.push(`id: "${m.id}" is not allowed`);
  }

  for (const field of ["name", "description", "author", "license"]) {
    if (!isText(m[field])) {
      problems.push(`${field}: required`);
    }
  }

  if (isText(m.description) && m.description === `${m.name} plugin.`) {
    problems.push("description: replace the template text");
  }

  for (const field of ["version", "minNakamaVersion"]) {
    if (!(isText(m[field]) && SEMVER.test(m[field]))) {
      problems.push(`${field}: must be a version such as 1.0.0`);
    }
  }

  if (m.icon !== undefined && !(isIconFile(m.icon) || isHttpsUrl(m.icon))) {
    problems.push(
      "icon: must be a PNG, JPEG, WebP, or SVG file in the draft, or an https URL"
    );
  }

  if (m.hooks !== undefined) {
    problems.push("hooks: not supported. Remove it");
  }

  if (packageJson) {
    if (packageJson.version !== m.version) {
      problems.push(
        `package.json version ${packageJson.version} must equal the manifest version ${m.version}`
      );
    }

    if (packageJson.type !== "module") {
      problems.push('package.json: set "type": "module"');
    }

    for (const field of [
      "dependencies",
      "optionalDependencies",
      "peerDependencies",
    ]) {
      if (Object.keys(packageJson[field] ?? {}).length) {
        problems.push(
          `package.json ${field}: remove; bundle libraries into the output`
        );
      }
    }
  }

  const actions = entriesOf(m.actions, "actions", problems);

  checkKeys(actions, "actions", problems);

  for (const [index, action] of actions) {
    const where = `actions[${index}] (${action.key})`;

    if (!isText(action.description)) {
      problems.push(`${where}.description: required`);
    } else if (EXAMPLE_ACTION.test(action.description)) {
      problems.push(`${where}.description: replace the example action`);
    }

    if (!isRelative(action.entry)) {
      problems.push(
        `${where}.entry: use a relative path such as actions/${action.key}.js`
      );
    }

    if (action.access !== "member" && action.access !== "admin") {
      problems.push(`${where}.access: must be "member" or "admin"`);
    }

    if (action.effect !== "read" && action.effect !== "write") {
      problems.push(`${where}.effect: must be "read" or "write"`);
    }

    if (
      action.exposeAsTool !== undefined &&
      typeof action.exposeAsTool !== "boolean"
    ) {
      problems.push(`${where}.exposeAsTool: must be true or false`);
    }

    if (action.inputSchema === undefined) {
      problems.push(`${where}.inputSchema: required`);
    } else {
      checkSchema(action.inputSchema, `${where}.inputSchema`, problems);
    }
  }

  if (m.ui !== undefined) {
    if (!(isText(m.ui?.pageLabel) && isRelative(m.ui?.assetsDir))) {
      problems.push("ui: needs pageLabel and a relative assetsDir");
    }

    if (!(isRelative(m.ui?.entryModule) && /\.m?js$/.test(m.ui.entryModule))) {
      problems.push(
        "ui.entryModule: use a relative .js path such as ui/app.js"
      );
    }
  }

  const workers = entriesOf(m.workers, "workers", problems);

  if (workers.length > 8) {
    problems.push("workers: at most 8");
  }

  checkKeys(workers, "workers", problems);

  for (const [index, worker] of workers) {
    if (!isText(worker.name)) {
      problems.push(`workers[${index}].name: required`);
    }

    if (!(isRelative(worker.entry) && /\.m?js$/.test(worker.entry))) {
      problems.push(`workers[${index}].entry: use a relative .js path`);
    }
  }

  const skills = entriesOf(m.skills, "skills", problems);
  checkKeys(skills, "skills", problems);

  for (const [index, skill] of skills) {
    if (!isRelative(skill.directory)) {
      problems.push(`skills[${index}].directory: use a relative path`);
    }
  }

  const ids = new Set();

  for (const [index, migration] of entriesOf(
    m.database?.migrations,
    "database.migrations",
    problems
  )) {
    if (!(isText(migration.id) && isRelative(migration.path))) {
      problems.push(
        `database.migrations[${index}]: needs id and a relative path`
      );
    } else if (ids.has(migration.id)) {
      problems.push(
        `database.migrations[${index}].id: duplicate "${migration.id}"`
      );
    }

    ids.add(migration.id);
  }

  return problems;
}

const SOURCE_EXTENSIONS = [".js", ".jsx", ".ts", ".tsx", ".mjs"];

async function exists(file) {
  return Boolean(await stat(file).catch(() => null));
}

async function readJson(file, problems) {
  let text;

  try {
    text = await readFile(file, "utf8");
  } catch {
    problems.push(`${path.basename(file)}: file is missing`);

    return null;
  }

  try {
    const value = JSON.parse(text);

    if (!isObject(value)) {
      problems.push(`${path.basename(file)}: must be a JSON object`);

      return null;
    }

    return value;
  } catch (error) {
    // Bun's JSON errors have no position. Hand edits mostly leave a double or
    // trailing comma, so point at that line when there is one.
    const slip = /,(\s*)[,}\]]/.exec(text);
    const where = slip ? `:${lineOf(text, slip.index)}` : "";
    const hint = slip ? ": extra comma" : "";

    problems.push(
      `${path.basename(file)}${where}: invalid JSON (${error.message})${hint}`
    );

    return null;
  }
}

// src/<name> builds to <dir>/<name>.js; the page is src/ui.jsx -> ui/app.js.
async function findSource(draft, name) {
  for (const extension of SOURCE_EXTENSIONS) {
    const file = path.join(draft, "src", name + extension);

    if (await exists(file)) {
      return file;
    }
  }

  return null;
}

/**
 * Check, bundle, and lint plugin-drafts/<id>. `failed` is true when a bundle
 * did not compile, apart from manifest and style problems.
 */
export async function buildDraft(draft, design = false) {
  const draftId = path.basename(draft);
  const problems = [];
  const built = [];
  let failed = false;

  const manifest = await readJson(
    path.join(draft, "nakama.plugin.json"),
    problems
  );

  const packageJson = await readJson(
    path.join(draft, "package.json"),
    problems
  );

  if (!manifest) {
    return { built, failed: true, problems, removed: [] };
  }

  problems.push(...checkManifest(manifest, packageJson, draftId));

  // checkManifest already reported bad lists; skip those.
  const items = (value) => entriesOf(value, "").map(([, item]) => item);
  const actions = items(manifest.actions);
  const workers = items(manifest.workers);
  const base = (entry) => path.basename(String(entry)).replace(/\.m?js$/, "");

  const outputs = [
    ...[...actions, ...workers].map((item) => [
      item.entry,
      "bun",
      base(item.entry),
    ]),
    ...(isObject(manifest.ui)
      ? [[manifest.ui.entryModule, "browser", "ui"]]
      : []),
  ].filter(([entry]) => isRelative(entry));

  // Each output builds from src/<name>, so two outputs cannot share a name.
  const sourceOwner = new Map();

  for (const [entry, target, name] of outputs) {
    const owner = sourceOwner.get(name);

    if (owner === entry) {
      continue;
    }

    if (owner) {
      problems.push(
        `${entry}: builds from src/${name} like ${owner}; give one of them another file name`
      );
      continue;
    }

    sourceOwner.set(name, entry);

    const source = await findSource(draft, name);

    if (!source) {
      if (!(await exists(path.join(draft, entry)))) {
        problems.push(`${entry}: no source found at src/${name}.js`);
      }

      continue;
    }

    const result = await Bun.build({
      entrypoints: [source],
      naming: path.basename(entry),
      outdir: path.join(draft, path.dirname(entry)),
      target,
    });

    if (result.success) {
      built.push(entry);
    } else {
      failed = true;
      problems.push(
        `${path.relative(draft, source)}: build failed\n${result.logs.map(String).join("\n")}`
      );
    }
  }

  // A renamed action leaves its old bundle behind, and the reviewer then reads
  // dead code. Drop bundles in action and worker folders the manifest skips.
  const removed = [];

  const entries = new Set(
    [...actions, ...workers].flatMap((item) =>
      isRelative(item.entry) ? [item.entry] : []
    )
  );

  // Never clean the draft root: its .js files are not bundles.
  const bundleDirs = new Set(
    [...entries].flatMap((entry) => {
      const dir = path.dirname(entry);

      return dir === "." ? [] : [dir];
    })
  );

  for (const dir of bundleDirs) {
    for (const file of await readdir(path.join(draft, dir)).catch(() => [])) {
      const entry = `${dir}/${file}`;

      if (/\.m?js$/.test(file) && !entries.has(entry)) {
        await rm(path.join(draft, entry), { force: true });
        removed.push(entry);
      }
    }
  }

  if (isIconFile(manifest.icon)) {
    const icon = path.join(draft, manifest.icon);
    const [folder, ...rest] = manifest.icon.split("/");

    if (rest.length && !DRAFT_FOLDERS.has(folder)) {
      problems.push(
        `${manifest.icon}: put the icon beside nakama.plugin.json or in assets/`
      );
    } else if (!(await exists(icon))) {
      problems.push(`${manifest.icon}: icon file is missing`);
    } else if ((await stat(icon)).size > ICON_MAX_BYTES) {
      problems.push(`${manifest.icon}: icon must be 1 MB or smaller`);
    }
  }

  for (const migration of items(manifest.database?.migrations)) {
    if (
      isRelative(migration.path) &&
      !(await exists(path.join(draft, migration.path)))
    ) {
      problems.push(`${migration.path}: migration file is missing`);
    }
  }

  for (const skill of items(manifest.skills)) {
    if (
      isRelative(skill.directory) &&
      !(await exists(path.join(draft, skill.directory, "SKILL.md")))
    ) {
      problems.push(`${skill.directory}/SKILL.md: file is missing`);
    }
  }

  const srcDir = path.join(draft, "src");
  const files = (await exists(srcDir)) ? await readdir(srcDir) : [];
  // The skill owns these; they may break the rules.

  for (const file of files.filter((name) => !/^(parts|sheet)\./.test(name))) {
    const source = await readFile(path.join(srcDir, file), "utf8");

    if (/\.(jsx|tsx)$/.test(file)) {
      problems.push(...lintPage(`src/${file}`, source, design));
    } else if (file.endsWith(".css")) {
      problems.push(...lintCss(`src/${file}`, source, draftId, design));
    }
  }

  if (design && files.includes("ui.css")) {
    const pages = await Promise.all(
      files
        .filter((file) => /\.(jsx|tsx)$/.test(file))
        .map((file) => readFile(path.join(srcDir, file), "utf8"))
    );

    const css = await readFile(path.join(srcDir, "ui.css"), "utf8");
    problems.push(...lintClasses("src/ui.css", css, pages.join("\n")));
  }

  return { built, failed, problems, removed };
}

function report(id, { built, problems, removed }) {
  if (problems.length) {
    console.error(
      `plugin-drafts/${id}: ${problems.length} problem(s). Fix all of them, then run this again.`
    );

    for (const problem of problems) {
      console.error(`- ${problem}`);
    }

    return false;
  }

  console.log(
    `Built plugin-drafts/${id}: ${built.join(", ") || "nothing to build"}.`
  );

  if (removed.length) {
    console.log(`Removed unused bundles: ${removed.join(", ")}.`);
  }

  return true;
}

if (import.meta.main) {
  const id = process.argv[2];

  if (!(id && PLUGIN_ID.test(id))) {
    console.error("Usage: bun build-plugin.mjs <plugin-id> [--design]");
    process.exit(1);
  }

  const draft = path.resolve("plugin-drafts", id);

  if (!(await exists(draft))) {
    console.error(`${draft} does not exist. Run from the profile workspace.`);
    process.exit(1);
  }

  const design = process.argv.includes("--design");

  if (report(id, await buildDraft(draft, design))) {
    console.log(`Next: call submit_plugin_draft with draftId "${id}".`);
  } else {
    process.exit(1);
  }
}
