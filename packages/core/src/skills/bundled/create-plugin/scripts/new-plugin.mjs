// Scaffold a plugin draft from ../template and build its actions and page.
// Usage: bun new-plugin.mjs <plugin-id> "<Plugin Name>" [action-key]
//        bun new-plugin.mjs <plugin-id> "<Plugin Name>" --<layout>
// A layout lays its own templates over ../template (see LAYOUTS).
// --record=<word> names the record of --data, --board, and --detail: task, or
// person/people when the plural is irregular. Default: item.
// --charts adds src/charts.jsx (line, bar, donut); --dashboard includes it.
// Run it from the profile workspace; it writes plugin-drafts/<plugin-id>/.
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildDraft, OFFICIAL_IDS } from "./build-plugin.mjs";

const PLUGIN_ID = /^[a-z][a-z0-9-]{0,63}$/;

const ACTION_KEY = /^[a-z][a-z0-9_-]{0,63}$/;

const RECORD = /^[a-z]{2,30}$/;

// Words that would break the code or SQL the record name goes into.
const TAKEN_WORDS = new Set(
  "await break busy case catch class confirm const context continue date db debugger default delete do else enum error export extends false finally for function id if implements import in input instanceof interface let match matches name needle new now null package private protected public query react return shown state static status super switch this throw true try typeof undefined value values var void while with yield".split(
    " "
  )
);

function plural(word) {
  if (/[^aeiou]y$/.test(word)) {
    return `${word.slice(0, -1)}ies`;
  }

  return /(s|x|z|ch|sh)$/.test(word) ? `${word}es` : `${word}s`;
}

const typeName = (word) => word[0].toUpperCase() + word.slice(1);

// Page layout -> template folders, in the order they are laid over ../template.
// An upgrade keeps old files in an installed skill, so when template files are
// renamed, rename their folder too.
const LAYOUTS = {
  board: ["record-template", "board-template"],
  dashboard: ["charts-template", "dashboard-template"],
  data: ["record-template"],
  detail: ["record-template", "detail-template"],
  feed: ["feed-template"],
  settings: ["settings-template"],
  sheet: ["sheet-template"],
};

const args = process.argv.slice(2);

const flags = args.flatMap((arg) =>
  arg.startsWith("--") ? [arg.slice(2)] : []
);

const recordFlag = flags.find((flag) => /^record(=|$)/.test(flag));

const layouts = flags.filter(
  (flag) => flag !== "charts" && flag !== recordFlag
);

const [layout] = layouts;

const charts = flags.includes("charts") || layout === "dashboard";

const [id, name, action = "greet"] = args.filter(
  (arg) => !arg.startsWith("--")
);

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (layouts.length > 1 || (layout && !Object.hasOwn(LAYOUTS, layout))) {
  fail(
    `Use one layout: ${Object.keys(LAYOUTS)
      .map((key) => `--${key}`)
      .join(", ")}. Only --charts and --record can go with it.`
  );
}

if (!(id && PLUGIN_ID.test(id))) {
  fail("Plugin ID must be lowercase letters, digits, and dashes.");
}

if (OFFICIAL_IDS.has(id)) {
  fail(`"${id}" is an official plugin ID. Choose another.`);
}

if (!name?.trim()) {
  fail("Plugin name is required.");
}

if (!ACTION_KEY.test(action)) {
  fail("Action key must be lowercase letters, digits, dashes, or underscores.");
}

const [record, records = plural(record)] = (recordFlag ?? "record=item")
  .slice("record=".length)
  .split("/");

if (recordFlag && !LAYOUTS[layout]?.includes("record-template")) {
  fail("--record goes with --data, --board, or --detail.");
}

if (
  record === records ||
  ![record, records].every(
    (word) => RECORD.test(word) && !TAKEN_WORDS.has(word)
  )
) {
  fail(
    "Use --record=<singular>, one lowercase word such as --record=task, or --record=person/people. If the word is refused, choose another."
  );
}

const skillDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const ACTION_TEMPLATE = path.join("src", "__ACTION_KEY__.js.tmpl");

const target = path.resolve("plugin-drafts", id);

if (await stat(target).catch(() => null)) {
  fail(`${target} already exists. Edit it instead.`);
}

const tokens = {
  __ACTION_KEY__: action,
  __PLUGIN_ID__: id,
  __PLUGIN_NAME__: name.trim().replaceAll('"', "'"),
  __RECORD__: record,
  __RECORDS__: records,
  __RECORDS_TYPE__: typeName(records),
  __RECORD_TYPE__: typeName(record),
};

function fill(text) {
  return Object.entries(tokens).reduce(
    (result, [token, value]) => result.replaceAll(token, () => value),
    text
  );
}

// Template file (relative path) -> source path. Later layers replace earlier
// ones, and a layout brings its own actions.
const sources = new Map();

const layers = new Set([
  "template",
  ...(layout ? LAYOUTS[layout] : []),
  ...(charts ? ["charts-template"] : []),
]);

for (const dir of layers) {
  const root = path.join(skillDir, dir);

  for (const entry of await readdir(root, { recursive: true })) {
    if (entry.endsWith(".tmpl") && !(layout && entry === ACTION_TEMPLATE)) {
      sources.set(entry, path.join(root, entry));
    }
  }
}

for (const [entry, source] of sources) {
  const output = path.join(target, fill(entry.slice(0, -".tmpl".length)));
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, fill(await readFile(source, "utf8")));
}

const { failed, problems } = await buildDraft(target);

if (failed) {
  fail(problems.join("\n"));
}

// Relative paths: the file tools take paths under the profile workspace.
const draft = path.join("plugin-drafts", id);

const edit = [...sources.keys()]
  .flatMap((entry) => {
    // Windows paths use a backslash.
    const file = fill(entry.slice(0, -".tmpl".length)).replaceAll("\\", "/");

    const editable =
      (/^(src|migrations)\//.test(file) || file.endsWith(".json")) &&
      !(
        file.endsWith(".d.ts") ||
        file.endsWith(".md") ||
        file.startsWith("src/board.") ||
        file.startsWith("src/charts.") ||
        file.startsWith("src/parts.") ||
        file.startsWith("src/sheet.")
      );

    return editable ? [file] : [];
  })
  .sort();

console.log(`Created ${draft} and built it.`);

console.log(`Edit: ${edit.map((entry) => `${draft}/${entry}`).join(", ")}`);

console.log(
  "Page parts: src/parts.jsx, already imported in src/ui.jsx. Do not edit parts.jsx or parts.css."
);

if (layout === "board") {
  console.log(
    "Board: src/board.jsx draws the columns, drag and drop, and the Move menu. Change what a card shows in CardBody in src/ui.jsx. Do not edit board.jsx or board.css."
  );
}

if (layout === "sheet") {
  console.log(
    "Sheet: src/sheet.jsx draws the whole page: a spreadsheet grid with a formula bar, keyboard moves, paste, and a menu to delete. Set the first columns in the migration. Do not edit the src/sheet.* files."
  );
}

if (charts) {
  console.log(
    'Charts: in src/ui.jsx, import { createCharts } from "./charts.jsx", then in apply: const { LineChart, BarChart, PieChart } = createCharts(ctx). Each takes data=[{ label, value }], plus optional format and label. Do not edit charts.jsx or charts.css.'
  );
}

if (problems.length) {
  console.log("Fix before submit:");

  for (const problem of problems) {
    console.log(`- ${problem}`);
  }
}

console.log(
  `Rebuild and check: bun ${path.join(skillDir, "scripts", "build-plugin.mjs")} ${id}`
);
