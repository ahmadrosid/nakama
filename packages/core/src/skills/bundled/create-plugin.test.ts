import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { validatePluginManifest } from "../../plugins";
import { discoverSkillDirectory } from "../discover";
import { ensureBundledSkillFiles } from "./install";

// spawnSync blocks the worker, so the test timeout cannot stop a child that
// does not exit. This fails the test instead of hanging the shard.
const SPAWN_TIMEOUT_MS = 30_000;

type SheetInput = {
  append?: Array<Array<{ column: string; value: string }>>;
  cells?: Array<{ column: string; row: string; value: string }>;
  id?: string;
  name?: string;
};

describe("create-plugin scaffold", () => {
  let configDir: string;

  beforeEach(async () => {
    configDir = await mkdtemp(join(tmpdir(), "nakama-bundled-skills-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;
    await mkdir(join(configDir, "agent", "skills"), { recursive: true });
  });

  afterEach(() => {
    delete process.env.NAKAMA_CONFIG_DIR;
  });

  test("installs the create-plugin scaffold that writes a built draft", async () => {
    await ensureBundledSkillFiles();

    const skill = await discoverSkillDirectory(
      join(configDir, "agent", "skills", "create-plugin")
    );

    expect(skill).not.toBeNull();
    expect(skill?.scriptIssues).toEqual([]);
    expect(skill?.hasTool).toBe(false);
    const workspace = await mkdtemp(join(tmpdir(), "nakama-plugin-ws-"));

    const script = join(
      configDir,
      "agent/skills/create-plugin/scripts/new-plugin.mjs"
    );

    const run = Bun.spawnSync(
      ["bun", script, "standup-digest", "Standup Digest", "summarize"],
      { cwd: workspace, timeout: SPAWN_TIMEOUT_MS }
    );

    expect(run.exitCode).toBe(0);

    const draft = join(workspace, "plugin-drafts", "standup-digest");

    const manifest = JSON.parse(
      await readFile(join(draft, "nakama.plugin.json"), "utf8")
    );

    expect(manifest.id).toBe("standup-digest");
    expect(manifest.actions[0].entry).toBe("actions/summarize.js");
    expect(manifest.ui.entryModule).toBe("ui/app.js");

    const page = await readFile(join(draft, "ui", "app.js"), "utf8");

    expect(page).toContain('[data-plugin-id="standup-digest"]');
    expect(page).not.toMatch(/from\s*"react/);
    expect(
      await Bun.file(join(draft, "actions", "summarize.js")).exists()
    ).toBe(true);

    const again = Bun.spawnSync(["bun", script, "standup-digest", "Again"], {
      cwd: workspace,
      timeout: SPAWN_TIMEOUT_MS,
    });

    expect(again.exitCode).toBe(1);
  });

  test("the create-plugin charts scaffold adds charts that pass the page checks", async () => {
    await ensureBundledSkillFiles();

    const workspace = await mkdtemp(join(tmpdir(), "nakama-plugin-ws-"));

    const scripts = join(configDir, "agent/skills/create-plugin/scripts");

    const draft = join(workspace, "plugin-drafts", "price-board");

    const run = (script: string, ...args: string[]) =>
      Bun.spawnSync(["bun", join(scripts, script), ...args], {
        cwd: workspace,
        timeout: SPAWN_TIMEOUT_MS,
      });

    expect(
      run("new-plugin.mjs", "price-board", "Price Board", "--charts").exitCode
    ).toBe(0);

    const pagePath = join(draft, "src", "ui.jsx");
    const page = await readFile(pagePath, "utf8");

    await Bun.write(
      pagePath,
      page
        .replace(
          'import css from "./ui.css" with { type: "text" };',
          'import css from "./ui.css" with { type: "text" };\nimport { createCharts } from "./charts.jsx";'
        )
        .replace(
          "ctx.styles(css);",
          'ctx.styles(css);\n  const { LineChart } = createCharts(ctx);\n  const Trend = () => <LineChart data={[]} />;\n  ctx.slots.register("tool:trend", Trend);'
        )
    );

    const manifestPath = join(draft, "nakama.plugin.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    manifest.description = "Track prices.";
    manifest.actions[0].description = "Read prices.";
    await Bun.write(manifestPath, JSON.stringify(manifest, null, 2));

    expect(run("build-plugin.mjs", "price-board").exitCode).toBe(0);
    expect(await readFile(join(draft, "ui", "app.js"), "utf8")).toContain(
      'data-plugin-id="price-board"'
    );
  });

  test("the create-plugin data scaffold builds working list and save actions", async () => {
    await ensureBundledSkillFiles();

    const workspace = await mkdtemp(join(tmpdir(), "nakama-plugin-ws-"));

    const script = join(
      configDir,
      "agent/skills/create-plugin/scripts/new-plugin.mjs"
    );

    const run = Bun.spawnSync(
      ["bun", script, "book-log", "Book Log", "--data"],
      {
        cwd: workspace,
        timeout: SPAWN_TIMEOUT_MS,
      }
    );

    expect(run.exitCode).toBe(0);

    const draft = join(workspace, "plugin-drafts", "book-log");

    const manifest = JSON.parse(
      await readFile(join(draft, "nakama.plugin.json"), "utf8")
    );

    expect(manifest.actions.map(({ key }: { key: string }) => key)).toEqual([
      "list_items",
      "save_item",
      "delete_item",
    ]);
    expect(await readdir(join(draft, "src"))).not.toContain("greet.js");

    const databasePath = join(draft, "test.sqlite");
    const db = new Database(databasePath);
    db.exec(
      await readFile(join(draft, manifest.database.migrations[0].path), "utf8")
    );
    db.close();

    const save = await import(join(draft, "actions", "save_item.js"));
    const list = await import(join(draft, "actions", "list_items.js"));
    const context = { databasePath };

    const { item } = await save.run(
      { name: "Dune", notes: "sci-fi", status: "done" },
      context
    );

    // An update keeps the fields it does not name.
    const updated = await save.run(
      { id: item.id, name: "Dune Messiah" },
      context
    );

    expect(updated.item).toMatchObject({ notes: "sci-fi", status: "done" });

    // A move names only the status, and a wrong id never creates a record.
    const moved = await save.run({ id: item.id, status: "doing" }, context);

    expect(moved.item).toMatchObject({ name: "Dune Messiah", status: "doing" });
    await expect(
      save.run({ id: "missing", name: "Typo" }, context)
    ).rejects.toThrow();
    await expect(save.run({ notes: "no name" }, context)).rejects.toThrow();

    await save.run({ name: "Emma" }, context);

    const all = await list.run({}, context);
    const found = await list.run({ query: "dune" }, context);

    expect(all.items).toHaveLength(2);
    expect(found.items.map(({ name }: { name: string }) => name)).toEqual([
      "Dune Messiah",
    ]);

    const remove = await import(join(draft, "actions", "delete_item.js"));
    await remove.run({ id: item.id }, context);

    const left = await list.run({}, context);

    expect(left.items.map(({ name }: { name: string }) => name)).toEqual([
      "Emma",
    ]);
    await expect(remove.run({ id: item.id }, context)).rejects.toThrow();

    const page = await readFile(join(draft, "ui", "app.js"), "utf8");

    expect(page).toContain('[data-plugin-id="book-log"]');
    expect(page).not.toMatch(/from\s*"react/);
  });

  test("the create-plugin scaffold names the record in the actions and the table", async () => {
    await ensureBundledSkillFiles();

    const workspace = await mkdtemp(join(tmpdir(), "nakama-plugin-ws-"));

    const script = join(
      configDir,
      "agent/skills/create-plugin/scripts/new-plugin.mjs"
    );

    // An install from before the rename still has these templates.
    const old = join(
      configDir,
      "agent/skills/create-plugin/data-template/src/save_item.js.tmpl"
    );

    await mkdir(dirname(old), { recursive: true });
    await writeFile(old, "export async function run() {}");

    const run = (...args: string[]) =>
      Bun.spawnSync(["bun", script, "team", "Team", ...args], {
        cwd: workspace,
        timeout: SPAWN_TIMEOUT_MS,
      });

    // Refused: a word the code cannot use, and a layout without records.
    expect(run("--data", "--record=class").exitCode).toBe(1);
    expect(run("--feed", "--record=task").exitCode).toBe(1);

    const scaffold = run("--data", "--record=person/people");

    expect(scaffold.exitCode).toBe(0);
    expect(scaffold.stdout.toString()).toContain("migrations/001_initial.sql");

    const draft = join(workspace, "plugin-drafts", "team");

    expect(await readdir(join(draft, "src"))).not.toContain("save_item.js");

    const databasePath = join(draft, "test.sqlite");
    const db = new Database(databasePath);
    db.exec(await readFile(join(draft, "migrations/001_initial.sql"), "utf8"));
    db.close();

    const save = await import(join(draft, "actions/save_person.js"));
    const list = await import(join(draft, "actions/list_people.js"));
    const saved = await save.run({ name: "Rina" }, { databasePath });

    expect(await list.run({}, { databasePath })).toEqual({
      people: [saved.person],
    });

    const { isOverdue } = await import(join(draft, "src/parts.jsx"));

    const day = (offset: number) => {
      const date = new Date();
      date.setDate(date.getDate() + offset);

      return date.toLocaleDateString("en-CA");
    };

    expect([day(-1), day(0), day(1), ""].map(isOverdue)).toEqual([
      true,
      false,
      false,
      false,
    ]);
  });

  test("the create-plugin sheet scaffold saves cells by column name, all or none", async () => {
    await ensureBundledSkillFiles();

    const workspace = await mkdtemp(join(tmpdir(), "nakama-plugin-ws-"));

    const scaffold = Bun.spawnSync(
      [
        "bun",
        join(configDir, "agent/skills/create-plugin/scripts/new-plugin.mjs"),
        "team-sheet",
        "Team Sheet",
        "--sheet",
      ],
      { cwd: workspace, timeout: SPAWN_TIMEOUT_MS }
    );

    expect(scaffold.exitCode).toBe(0);

    const draft = join(workspace, "plugin-drafts", "team-sheet");

    const manifest = await readFile(join(draft, "nakama.plugin.json"), "utf8");
    expect(() => validatePluginManifest(JSON.parse(manifest))).not.toThrow();

    const context = { databasePath: join(draft, "test.sqlite") };
    const db = new Database(context.databasePath);
    db.exec(await readFile(join(draft, "migrations/001_initial.sql"), "utf8"));
    db.close();

    const action = async (key: string, input: SheetInput) =>
      (await import(join(draft, "actions", `${key}.js`))).run(input, context);

    const { added } = await action("save_cells", {
      append: [[{ column: "a", value: "Rent" }], []],
    });

    const { column } = await action("save_column", { name: "Cost" });

    await action("save_cells", {
      cells: [{ column: "cost", row: added[0], value: "12\n00" }],
    });

    // One wrong cell: the good one before it is not saved.
    await expect(
      action("save_cells", {
        cells: [
          { column: "a", row: added[0], value: "Lost" },
          { column: "a", row: "missing", value: "x" },
        ],
      })
    ).rejects.toThrow();
    await expect(action("save_column", { name: "COST" })).rejects.toThrow();
    await expect(
      action("save_cells", { append: Array.from({ length: 499 }, () => []) })
    ).rejects.toThrow();

    await action("delete_row", { id: added[1] });
    await action("delete_column", { id: "b" });

    expect(await action("read_sheet", {})).toEqual({
      columns: [
        { id: "a", name: "Column 1" },
        { id: "c", name: "Column 3" },
        column,
      ],
      rows: [{ cells: { a: "Rent", [column.id]: "12 00" }, id: added[0] }],
    });
  });

  test("the create-plugin settings scaffold keeps the API key off the page", async () => {
    await ensureBundledSkillFiles();

    const workspace = await mkdtemp(join(tmpdir(), "nakama-plugin-ws-"));

    const script = join(
      configDir,
      "agent/skills/create-plugin/scripts/new-plugin.mjs"
    );

    const run = (...args: string[]) =>
      Bun.spawnSync(["bun", script, "crm-sync", "CRM Sync", ...args], {
        cwd: workspace,
        timeout: SPAWN_TIMEOUT_MS,
      });

    expect(run("--settings", "--feed").exitCode).toBe(1);
    expect(run("--unknown").exitCode).toBe(1);
    expect(run("--settings").exitCode).toBe(0);

    const actions = join(workspace, "plugin-drafts", "crm-sync", "actions");
    const save = await import(join(actions, "save_settings.js"));
    const read = await import(join(actions, "get_settings.js"));
    const context = { dataDir: join(workspace, "data") };

    await save.run({ apiKey: "k-123", apiUrl: "https://a.test" }, context);
    await save.run({ enabled: false }, context);

    expect((await read.run({}, context)).settings).toEqual({
      apiUrl: "https://a.test",
      enabled: false,
      hasApiKey: true,
    });

    await save.run({ apiKey: "" }, context);

    expect((await read.run({}, context)).settings.hasApiKey).toBe(false);
  });

  test("build-plugin passes a finished draft and lists each problem in a broken one", async () => {
    await ensureBundledSkillFiles();

    const workspace = await mkdtemp(join(tmpdir(), "nakama-plugin-ws-"));

    const scripts = join(configDir, "agent/skills/create-plugin/scripts");

    const draft = join(workspace, "plugin-drafts", "task-hub");

    const run = (script: string, ...args: string[]) =>
      Bun.spawnSync(["bun", join(scripts, script), ...args], {
        cwd: workspace,
        timeout: SPAWN_TIMEOUT_MS,
      });

    expect(
      run("new-plugin.mjs", "task-hub", "Task Hub", "list_tasks").exitCode
    ).toBe(0);

    const manifestPath = join(draft, "nakama.plugin.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    manifest.description = "List my open tasks.";
    manifest.actions[0].description = "List open tasks.";
    await Bun.write(manifestPath, JSON.stringify(manifest, null, 2));
    await Bun.write(join(draft, "actions", "list_tasks.js"), "");
    // A bundle left behind by a renamed action.
    await Bun.write(join(draft, "actions", "old_action.js"), "");

    const passed = run("build-plugin.mjs", "task-hub");

    expect(passed.exitCode).toBe(0);
    // The build rewrote the emptied bundle from src/ and dropped the stale one.
    expect(
      await readFile(join(draft, "actions", "list_tasks.js"), "utf8")
    ).toContain("run");
    expect(await readdir(join(draft, "actions"))).toEqual(["list_tasks.js"]);

    manifest.actions[0].inputSchema.properties.name.default = "me";
    await Bun.write(manifestPath, JSON.stringify(manifest, null, 2));

    const pagePath = join(draft, "src", "ui.jsx");
    const page = await readFile(pagePath, "utf8");
    await Bun.write(
      pagePath,
      page.replace(
        "<Card>",
        "<h1>Tasks</h1><Table><TableBody><TableRow><TableCell><Button>Close</Button></TableCell></TableRow></TableBody></Table><Card>"
      )
    );
    await Bun.write(
      join(draft, "src", "ui.css"),
      `${await readFile(join(draft, "src", "ui.css"), "utf8")}\n.loose { color: #fff; }\n`
    );

    const broken = run("build-plugin.mjs", "task-hub");

    const problems = broken.stderr
      .toString()
      .split("\n")
      .filter((line) => line.startsWith("- "));

    expect(broken.exitCode).toBe(1);
    // Schema keyword, heading, button column, unscoped rule, and hex color.
    expect(problems).toHaveLength(5);

    // A design from the user drops the style rules, not the schema and scope.
    const design = run("build-plugin.mjs", "task-hub", "--design");

    expect(design.exitCode).toBe(1);
    expect(design.stderr.toString().match(/^- /gm)).toHaveLength(2);

    delete manifest.actions[0].inputSchema.properties.name.default;
    await Bun.write(manifestPath, JSON.stringify(manifest, null, 2));
    await Bun.write(
      join(draft, "src", "ui.css"),
      '[data-plugin-id="task-hub"] { color: #fff; }\n'
    );

    expect(run("build-plugin.mjs", "task-hub").exitCode).toBe(1);
    expect(run("build-plugin.mjs", "task-hub", "--design").exitCode).toBe(0);

    await Bun.write(manifestPath, '{\n  "id": "task-hub",,\n}');

    expect(run("build-plugin.mjs", "task-hub").exitCode).toBe(1);
  });

  test("build-plugin reports bad lists, shared sources, and unscoped @media rules without crashing", async () => {
    await ensureBundledSkillFiles();

    const workspace = await mkdtemp(join(tmpdir(), "nakama-plugin-ws-"));

    const scripts = join(configDir, "agent/skills/create-plugin/scripts");

    const draft = join(workspace, "plugin-drafts", "task-hub");

    const run = (script: string, ...args: string[]) =>
      Bun.spawnSync(["bun", join(scripts, script), ...args], {
        cwd: workspace,
        timeout: SPAWN_TIMEOUT_MS,
      });

    expect(
      run("new-plugin.mjs", "task-hub", "Task Hub", "list_tasks").exitCode
    ).toBe(0);

    const manifestPath = join(draft, "nakama.plugin.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    // A real description may end in "plugin."; only the template text fails.
    manifest.description = "Show tasks from the Jira plugin.";
    manifest.actions[0].description = "List open tasks.";
    manifest.actions[0].inputSchema.required = [];
    manifest.skills = [null];
    manifest.workers = [
      { entry: "workers/list_tasks.js", key: "sync", name: "Sync" },
    ];
    await Bun.write(manifestPath, JSON.stringify(manifest, null, 2));

    await Bun.write(
      join(draft, "src", "ui.css"),
      `${await readFile(join(draft, "src", "ui.css"), "utf8")}\n@media (max-width: 600px) { .row { display: none; } }\n`
    );

    const broken = run("build-plugin.mjs", "task-hub");
    const stderr = broken.stderr.toString();

    expect(broken.exitCode).toBe(1);
    expect(stderr).not.toContain("TypeError");
    // The null skill, the worker sharing src/list_tasks, and the @media rule.
    expect(
      stderr.split("\n").filter((line) => line.startsWith("- "))
    ).toHaveLength(3);

    await Bun.write(manifestPath, "null");

    const empty = run("build-plugin.mjs", "task-hub");

    expect(empty.exitCode).toBe(1);
  });

  test("build-plugin accepts and rejects the same manifests as the host", async () => {
    const scriptPath = join(
      import.meta.dir,
      "create-plugin",
      "scripts",
      "build-plugin.mjs"
    );

    const schemas = [
      { properties: {}, required: [], type: "object" },
      {
        properties: { q: { type: "string" } },
        required: ["q"],
        type: "object",
      },
      { properties: { q: { default: "", type: "string" } }, type: "object" },
      { enum: [], type: "string" },
      { type: "date" },
    ];

    const manifests = schemas.map((inputSchema) => ({
      actions: [
        {
          access: "member",
          description: "List tasks.",
          effect: "read",
          entry: "actions/list.js",
          inputSchema,
          key: "list",
        },
      ],
      apiVersion: 1,
      author: "Team",
      description: "Track tasks.",
      id: "task-hub",
      license: "MIT",
      minNakamaVersion: "0.4.47",
      name: "Task Hub",
      version: "1.0.0",
    }));

    // SAFETY: The script exports checkManifest; this test pins its shape.
    const { checkManifest } = (await import(scriptPath)) as {
      checkManifest: (
        manifest: (typeof manifests)[number],
        packageJson: { type: string; version: string },
        draftId: string
      ) => string[];
    };

    for (const value of manifests) {
      const host = validatePluginManifest(value).ok;

      const script =
        checkManifest(value, { type: "module", version: "1.0.0" }, "task-hub")
          .length === 0;

      expect({ schema: value.actions[0]?.inputSchema, script }).toEqual({
        schema: value.actions[0]?.inputSchema,
        script: host,
      });
    }
  });
});
