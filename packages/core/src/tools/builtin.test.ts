import { afterEach, describe, expect, test } from "bun:test";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { MAX_HTML_ARTIFACT_BYTES } from "../artifact-mime";
import { convertDocxToMarkdown } from "../docx-text";
import { getGlobalSkillsDir } from "../skills/paths";
import { getProfileSoulDir } from "../soul/resolve";
import {
  PathGuardError,
  runDeleteFile,
  runEditFile,
  runReadFile,
  runWriteDocx,
  runWriteFile,
  setDefaultFileGuardOptions,
  writeFileTool,
} from "./builtin";
import { buildToolExecutionContext } from "./context";
import { runSearchFiles } from "./search-files";

const PROFILE_CONTEXT = { orgId: "org_test", profileId: "profile_test" };

const originalConfigDir = process.env.NAKAMA_CONFIG_DIR;

describe("file builtin tools", () => {
  let tempDir = "";
  let configDir = "";

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { force: true, recursive: true });
      tempDir = "";
    }

    if (configDir) {
      await rm(configDir, { force: true, recursive: true });
      configDir = "";
    }

    if (originalConfigDir === undefined) {
      delete process.env.NAKAMA_CONFIG_DIR;
    } else {
      process.env.NAKAMA_CONFIG_DIR = originalConfigDir;
    }

    setDefaultFileGuardOptions({});
  });

  test("write_file creates nested files", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-write-"));
    const targetPath = path.join(tempDir, "nested", "hello.txt");

    const result = await runWriteFile(
      { content: "hello world", path: targetPath },
      PROFILE_CONTEXT,
      { workspaceRoot: tempDir }
    );

    expect(result.path).toBe(await realpath(targetPath));
    expect(result.bytesWritten).toBe(11);
    expect(await readFile(targetPath, "utf8")).toBe("hello world");
  });

  test("file tools cannot read or change attachment bytes", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-files-"));
    const attachmentDir = path.join(tempDir, "attachments");
    await mkdir(attachmentDir);
    await writeFile(path.join(attachmentDir, "att_private"), "private-token");
    const options = { workspaceRoot: tempDir };
    const pathInput = { path: "attachments/att_private" };

    await expect(
      runReadFile(pathInput, PROFILE_CONTEXT, options)
    ).rejects.toBeInstanceOf(PathGuardError);
    await expect(
      runWriteFile(
        { ...pathInput, content: "changed" },
        PROFILE_CONTEXT,
        options
      )
    ).rejects.toBeInstanceOf(PathGuardError);
    await expect(
      runEditFile(
        { ...pathInput, edits: [{ oldText: "private", newText: "changed" }] },
        PROFILE_CONTEXT,
        options
      )
    ).rejects.toBeInstanceOf(PathGuardError);
    await expect(
      runDeleteFile(pathInput, PROFILE_CONTEXT, options)
    ).rejects.toBeInstanceOf(PathGuardError);
    expect(
      await readFile(path.join(attachmentDir, "att_private"), "utf8")
    ).toBe("private-token");
  });

  test("a group shared folder is readable by another profile, and only with sharedDir set", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-shared-"));
    const sharedDir = path.join(tempDir, "shared");
    const writer = path.join(tempDir, "writer");
    const reader = path.join(tempDir, "reader");
    const file = path.join(sharedDir, "outline.md");

    await mkdir(sharedDir);
    await mkdir(writer);
    await mkdir(reader);

    await runWriteFile({ content: "act one", path: file }, PROFILE_CONTEXT, {
      workspaceRoot: writer,
    }).then(
      () => {
        throw new Error("write outside the workspace should fail");
      },
      (error) => expect(error).toBeInstanceOf(PathGuardError)
    );

    await runWriteFile(
      { content: "act one", path: file },
      { ...PROFILE_CONTEXT, sharedDir },
      { workspaceRoot: writer }
    );

    const read = await runReadFile(
      { path: file },
      { ...PROFILE_CONTEXT, sharedDir },
      { workspaceRoot: reader }
    );

    expect(read.content).toBe("act one");
    await expect(
      runReadFile({ path: file }, PROFILE_CONTEXT, { workspaceRoot: reader })
    ).rejects.toBeInstanceOf(PathGuardError);
  });

  test("HTML file tools accept the byte limit and reject growth without changing the file", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-html-limit-"));
    const opts = { workspaceRoot: tempDir };
    const target = "artifacts/page.html";
    const content = `A${"é".repeat((MAX_HTML_ARTIFACT_BYTES - 2) / 2)}Z`;

    const saved = await runWriteFile(
      { content, path: target },
      PROFILE_CONTEXT,
      opts
    );

    expect(saved.bytesWritten).toBe(MAX_HTML_ARTIFACT_BYTES);
    const read = await runReadFile({ path: target }, PROFILE_CONTEXT, opts);
    expect(read.bytesRead).toBe(MAX_HTML_ARTIFACT_BYTES);
    expect(read.content).toBe(content);

    const edited = await runEditFile(
      { edits: [{ newText: "B", oldText: "A" }], path: target },
      PROFILE_CONTEXT,
      opts
    );

    expect(edited.bytesWritten).toBe(MAX_HTML_ARTIFACT_BYTES);
    await expect(
      runEditFile(
        { edits: [{ newText: "BB", oldText: "B" }], path: target },
        PROFILE_CONTEXT,
        opts
      )
    ).rejects.toThrow(PathGuardError);
    expect(await readFile(saved.path, "utf8")).toBe(`B${content.slice(1)}`);
    await expect(
      runWriteFile(
        { content: `${content}!`, path: target },
        PROFILE_CONTEXT,
        opts
      )
    ).rejects.toThrow(PathGuardError);
    expect(await readdir(path.dirname(saved.path))).toEqual(["page.html"]);
    await writeFile(saved.path, `${content}!`);
    await expect(
      runReadFile({ path: target }, PROFILE_CONTEXT, opts)
    ).rejects.toThrow(PathGuardError);
  });

  test("HTML limits respect smaller settings and cannot be raised past 16MB", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-html-settings-"));
    const opts = { workspaceRoot: tempDir };
    setDefaultFileGuardOptions({ maxFileBytes: 10 });
    await expect(
      runWriteFile(
        { content: "x".repeat(11), path: "page.htm" },
        PROFILE_CONTEXT,
        opts
      )
    ).rejects.toThrow(PathGuardError);
    setDefaultFileGuardOptions({ maxFileBytes: MAX_HTML_ARTIFACT_BYTES + 100 });
    await expect(
      runWriteFile(
        {
          content: "x".repeat(MAX_HTML_ARTIFACT_BYTES + 1),
          path: "page.xhtml",
        },
        PROFILE_CONTEXT,
        opts
      )
    ).rejects.toThrow(PathGuardError);
    setDefaultFileGuardOptions({});
    await expect(
      runWriteFile(
        { content: "x".repeat(10 * 1024 * 1024 + 1), path: "notes.txt" },
        PROFILE_CONTEXT,
        opts
      )
    ).rejects.toThrow(PathGuardError);
  });

  test("write_file preserves indentation and boundary whitespace", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-write-"));
    const content = "    caf\u00e9\r\n    second line\r\n\r\n";

    const result = await runWriteFile(
      { content, path: "snippet.md" },
      PROFILE_CONTEXT,
      { workspaceRoot: tempDir }
    );

    expect(await readFile(result.path, "utf8")).toBe(content);
    expect(result.bytesWritten).toBe(Buffer.byteLength(content, "utf8"));
  });

  test("write_file content pattern accepts full documents under constrained decoding", () => {
    // SAFETY: writeFileInputSchema generates this string pattern for content.
    const schema = writeFileTool.parameters as {
      properties: { content: { pattern: string } };
    };

    const pattern = new RegExp(`^(?:${schema.properties.content.pattern})$`);

    expect(
      pattern.test("\n<!doctype html>\n<p>Harbor Launch — café</p>\n")
    ).toBe(true);
    expect(pattern.test("    first line\r\n    second line\r\n")).toBe(true);
    expect(pattern.test(" \t\r\n")).toBe(false);
    expect(pattern.test("")).toBe(false);
  });

  test("write_file still rejects whitespace-only content", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-write-"));
    await expect(
      runWriteFile({ content: " \t\r\n", path: "notes.txt" }, PROFILE_CONTEXT, {
        workspaceRoot: tempDir,
      })
    ).rejects.toThrow();
  });

  test("write_file adds a date suffix when an artifact filename already exists", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-write-"));
    const artifactsDir = path.join(tempDir, "artifacts");
    await mkdir(artifactsDir, { recursive: true });
    const existingPath = path.join(artifactsDir, "report.md");
    await writeFile(existingPath, "existing", "utf8");
    const dateSuffix = new Date().toISOString().slice(0, 10);

    const result = await runWriteFile(
      { content: "new report", path: "artifacts/report.md" },
      { ...PROFILE_CONTEXT, sessionId: "session_suffix" },
      { workspaceRoot: tempDir }
    );

    expect(result.path).toBe(
      path.join(await realpath(artifactsDir), `report-${dateSuffix}.md`)
    );
    expect(await readFile(existingPath, "utf8")).toBe("existing");
    expect(await readFile(result.path, "utf8")).toBe("new report");
  });

  test("write_file remaps artifact metadata sidecar after suffixing content", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-write-"));
    const artifactsDir = path.join(tempDir, "artifacts");
    await mkdir(artifactsDir, { recursive: true });
    const existingPath = path.join(artifactsDir, "report.md");
    await writeFile(existingPath, "existing", "utf8");
    const dateSuffix = new Date().toISOString().slice(0, 10);

    const context = { ...PROFILE_CONTEXT, sessionId: "session_meta_suffix" };

    const contentResult = await runWriteFile(
      { content: "new report", path: "artifacts/report.md" },
      context,
      { workspaceRoot: tempDir }
    );

    const metaResult = await runWriteFile(
      {
        content: JSON.stringify({
          mimeType: "text/markdown",
          savedAt: "2026-07-14T12:00:00.000Z",
          sizeBytes: 10,
        }),
        path: "artifacts/report.md.nakama-meta.json",
      },
      context,
      { workspaceRoot: tempDir }
    );

    expect(contentResult.path).toBe(
      path.join(await realpath(artifactsDir), `report-${dateSuffix}.md`)
    );
    expect(metaResult.path).toBe(
      path.join(
        await realpath(artifactsDir),
        `report-${dateSuffix}.md.nakama-meta.json`
      )
    );
  });

  test("write_file sends the metadata sidecar to the new file after the name is free again", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-write-"));
    const artifactsDir = path.join(tempDir, "artifacts");
    await mkdir(artifactsDir, { recursive: true });
    await writeFile(path.join(artifactsDir, "report.md"), "existing", "utf8");

    const context = { ...PROFILE_CONTEXT, sessionId: "session_stale_remap" };

    const meta = {
      content: JSON.stringify({
        mimeType: "text/markdown",
        savedAt: "2026-12-26T00:00:00.000Z",
        sizeBytes: 3,
      }),
      path: "artifacts/report.md.nakama-meta.json",
    };

    await runWriteFile(
      { content: "suffixed", path: "artifacts/report.md" },
      context,
      { workspaceRoot: tempDir }
    );
    await rm(artifactsDir, { force: true, recursive: true });

    const content = await runWriteFile(
      { content: "new", path: "artifacts/report.md" },
      context,
      { workspaceRoot: tempDir }
    );

    const sidecar = await runWriteFile(meta, context, {
      workspaceRoot: tempDir,
    });

    expect(sidecar.path).toBe(`${content.path}.nakama-meta.json`);
  });

  test("write_file keeps one workspace's artifact remap out of another", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-write-"));
    const first = path.join(tempDir, "first");
    const second = path.join(tempDir, "second");
    await mkdir(path.join(first, "artifacts"), { recursive: true });
    await mkdir(second, { recursive: true });
    await writeFile(path.join(first, "artifacts", "report.md"), "x", "utf8");

    await runWriteFile(
      { content: "suffixed", path: "artifacts/report.md" },
      { orgId: "org_first", profileId: "profile_first" },
      { workspaceRoot: first }
    );

    const otherContext = { orgId: "org_second", profileId: "profile_second" };

    const content = await runWriteFile(
      { content: "plain", path: "artifacts/report.md" },
      otherContext,
      { workspaceRoot: second }
    );

    const sidecar = await runWriteFile(
      {
        content: JSON.stringify({
          mimeType: "text/markdown",
          savedAt: "2026-12-26T00:00:00.000Z",
          sizeBytes: 5,
        }),
        path: "artifacts/report.md.nakama-meta.json",
      },
      otherContext,
      { workspaceRoot: second }
    );

    expect(sidecar.path).toBe(`${content.path}.nakama-meta.json`);
  });

  test("write_file refuses other orgs' and install-global tool directories", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-write-"));
    configDir = await mkdtemp(path.join(os.tmpdir(), "nakama-config-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;

    for (const toolsDir of [
      path.join(configDir, "orgs", "org_other", "tools"),
      path.join(configDir, "tools"),
    ]) {
      await mkdir(toolsDir, { recursive: true });

      await expect(
        runWriteFile(
          {
            content: "export async function run() { return null; }",
            path: path.join(toolsDir, "echo.js"),
          },
          PROFILE_CONTEXT,
          { workspaceRoot: tempDir }
        )
      ).rejects.toThrow(PathGuardError);
    }
  });

  test("write_file refuses the org's custom tool modules for a member", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-write-"));
    configDir = await mkdtemp(path.join(os.tmpdir(), "nakama-config-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;

    const toolsDir = path.join(
      configDir,
      "orgs",
      PROFILE_CONTEXT.orgId,
      "tools"
    );

    await mkdir(toolsDir, { recursive: true });

    const targetPath = path.join(toolsDir, "echo.js");

    await expect(
      runWriteFile(
        {
          content: "export async function run() { return null; }",
          path: targetPath,
        },
        { ...PROFILE_CONTEXT, orgRole: "member" },
        { workspaceRoot: tempDir }
      )
    ).rejects.toThrow(PathGuardError);
  });

  test("write_file allows the org's custom tool modules for an org admin", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-write-"));
    configDir = await mkdtemp(path.join(os.tmpdir(), "nakama-config-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;

    const toolsDir = path.join(
      configDir,
      "orgs",
      PROFILE_CONTEXT.orgId,
      "tools"
    );

    await mkdir(toolsDir, { recursive: true });

    const targetPath = path.join(toolsDir, "echo.js");

    const result = await runWriteFile(
      {
        content: "export async function run() { return null; }",
        path: targetPath,
      },
      { ...PROFILE_CONTEXT, orgRole: "admin" },
      { workspaceRoot: tempDir }
    );

    expect(result.path).toBe(await realpath(targetPath));
    expect(await readFile(targetPath, "utf8")).toContain(
      "export async function run"
    );
  });

  test("delete_file removes a file", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-delete-"));
    const targetPath = path.join(tempDir, "remove-me.txt");
    await mkdir(path.dirname(targetPath), { recursive: true });
    await writeFile(targetPath, "temp", "utf8");
    const resolvedTargetPath = await realpath(targetPath);

    const result = await runDeleteFile({ path: targetPath }, PROFILE_CONTEXT, {
      workspaceRoot: tempDir,
    });

    expect(result).toEqual({ deleted: true, path: resolvedTargetPath });
    await expect(readFile(targetPath, "utf8")).rejects.toThrow();
  });

  test("edit_file replaces a unique text match", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-edit-"));
    const targetPath = path.join(tempDir, "note.txt");
    await writeFile(targetPath, "hello old world", "utf8");

    const result = await runEditFile(
      { edits: [{ newText: "new", oldText: "old" }], path: targetPath },
      PROFILE_CONTEXT,
      { workspaceRoot: tempDir }
    );

    expect(result.path).toBe(await realpath(targetPath));
    expect(result.replacements).toBe(1);
    expect(result.fuzzyMatches).toBe(0);
    expect(await readFile(targetPath, "utf8")).toBe("hello new world");
  });

  test("edit_file resolves relative paths from profile workspace", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-edit-"));
    await writeFile(path.join(tempDir, "note.txt"), "relative old", "utf8");

    const result = await runEditFile(
      { edits: [{ newText: "new", oldText: "old" }], path: "note.txt" },
      PROFILE_CONTEXT,
      { workspaceRoot: tempDir }
    );

    expect(result.path).toBe(path.join(await realpath(tempDir), "note.txt"));
    expect(await readFile(result.path, "utf8")).toBe("relative new");
  });

  test("edit_file applies multiple edits against the original file", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-edit-"));
    const targetPath = path.join(tempDir, "note.txt");
    await writeFile(targetPath, "one two three", "utf8");

    const result = await runEditFile(
      {
        edits: [
          { newText: "two", oldText: "one" },
          { newText: "one", oldText: "three" },
        ],
        path: targetPath,
      },
      PROFILE_CONTEXT,
      { workspaceRoot: tempDir }
    );

    expect(result.replacements).toBe(2);
    expect(await readFile(targetPath, "utf8")).toBe("two two one");
  });

  test("edit_file rejects ambiguous matches", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-edit-"));
    const targetPath = path.join(tempDir, "note.txt");
    await writeFile(targetPath, "old and old", "utf8");

    await expect(
      runEditFile(
        { edits: [{ newText: "new", oldText: "old" }], path: targetPath },
        PROFILE_CONTEXT,
        { workspaceRoot: tempDir }
      )
    ).rejects.toThrow("ambiguous");
    expect(await readFile(targetPath, "utf8")).toBe("old and old");
  });

  test("edit_file rejects overlapping edits", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-edit-"));
    const targetPath = path.join(tempDir, "note.txt");
    await writeFile(targetPath, "abcdef", "utf8");

    await expect(
      runEditFile(
        {
          edits: [
            { newText: "ABC", oldText: "abc" },
            { newText: "BCD", oldText: "bcd" },
          ],
          path: targetPath,
        },
        PROFILE_CONTEXT,
        { workspaceRoot: tempDir }
      )
    ).rejects.toThrow("overlaps");
    expect(await readFile(targetPath, "utf8")).toBe("abcdef");
  });

  test("edit_file fuzzy matches line endings and smart punctuation", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-edit-"));
    const targetPath = path.join(tempDir, "note.txt");
    await writeFile(
      targetPath,
      "before\r\nsay “hello”—now\r\nafter\r\n",
      "utf8"
    );

    const result = await runEditFile(
      {
        edits: [{ newText: "say goodbye", oldText: 'say "hello"-now' }],
        path: targetPath,
      },
      PROFILE_CONTEXT,
      { workspaceRoot: tempDir }
    );

    expect(result.fuzzyMatches).toBe(1);
    expect(await readFile(targetPath, "utf8")).toBe(
      "before\r\nsay goodbye\r\nafter\r\n"
    );
  });

  test("edit_file preserves CRLF style in replacement text", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-edit-"));
    const targetPath = path.join(tempDir, "note.txt");
    await writeFile(targetPath, "before\r\nold block\r\nafter\r\n", "utf8");

    await runEditFile(
      {
        edits: [{ newText: "new\nblock", oldText: "old block" }],
        path: targetPath,
      },
      PROFILE_CONTEXT,
      { workspaceRoot: tempDir }
    );

    expect(await readFile(targetPath, "utf8")).toBe(
      "before\r\nnew\r\nblock\r\nafter\r\n"
    );
  });

  test("edit_file fuzzy matching ignores trailing whitespace", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-edit-"));
    const targetPath = path.join(tempDir, "note.txt");
    await writeFile(targetPath, "alpha  \nbeta\n", "utf8");

    const result = await runEditFile(
      {
        edits: [{ newText: "ALPHA\nbeta", oldText: "alpha\nbeta" }],
        path: targetPath,
      },
      PROFILE_CONTEXT,
      { workspaceRoot: tempDir }
    );

    expect(result.fuzzyMatches).toBe(1);
    expect(await readFile(targetPath, "utf8")).toBe("ALPHA\nbeta\n");
  });

  // The oldText values below are copied from a real session where the model
  // mangled the JSON escapes in oldText but not in newText.
  const REMINDER_SOURCE = [
    "  const db = new Database(context.databasePath);",
    "  try {",
    '    if (!db.query(`SELECT id FROM contacts WHERE id = ?`).get(contactId)) throw new Error("contact not found");',
    "    const id = crypto.randomUUID();",
    "",
  ].join("\n");

  const REMINDER_NEW_TEXT = [
    "  const db = new Database(context.databasePath);",
    "  try {",
    "    db.exec(`CREATE TABLE IF NOT EXISTS reminders (id TEXT)`);",
    '    if (!db.query(`SELECT id FROM contacts WHERE id = ?`).get(contactId)) throw new Error("contact not found");',
  ].join("\n");

  const REMINDER_RESULT = [
    REMINDER_NEW_TEXT,
    "    const id = crypto.randomUUID();",
    "",
  ].join("\n");

  test.each([
    {
      name: "newlines arrive as a bare n and quotes are dropped",
      oldText:
        "  const db = new Database(context.databasePath);n  try {n    if (!db.query(`SELECT id FROM contacts WHERE id = ?`).get(contactId)) throw new Error(contact not found);",
    },
    {
      name: "newlines are dropped and quotes are dropped",
      oldText:
        "  const db = new Database(context.databasePath);  try {    if (!db.query(`SELECT id FROM contacts WHERE id = ?`).get(contactId)) throw new Error(contact not found);",
    },
    {
      name: "escapes arrive double-escaped",
      oldText:
        '  const db = new Database(context.databasePath);\\n  try {\\n    if (!db.query(`SELECT id FROM contacts WHERE id = ?`).get(contactId)) throw new Error(\\"contact not found\\");',
    },
  ])("edit_file recovers oldText when $name", async ({ oldText }) => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-edit-"));
    const targetPath = path.join(tempDir, "create_reminder.js");
    await writeFile(targetPath, REMINDER_SOURCE, "utf8");

    const result = await runEditFile(
      {
        edits: [{ newText: REMINDER_NEW_TEXT, oldText }],
        path: targetPath,
      },
      PROFILE_CONTEXT,
      { workspaceRoot: tempDir }
    );

    expect(result.replacements).toBe(1);
    expect(await readFile(targetPath, "utf8")).toBe(REMINDER_RESULT);
  });

  test("edit_file recovers SQL whose newline was dropped", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-edit-"));
    const targetPath = path.join(tempDir, "001_initial.sql");
    await writeFile(
      targetPath,
      "CREATE INDEX a_idx ON interactions(contact_id);\nCREATE INDEX b_idx ON contacts(updated_at);\n",
      "utf8"
    );

    await runEditFile(
      {
        edits: [
          {
            newText:
              "CREATE INDEX a_idx ON interactions(contact_id);\nCREATE INDEX b_idx ON contacts(updated_at);\n\nCREATE TABLE reminders (id TEXT);",
            oldText:
              "CREATE INDEX a_idx ON interactions(contact_id);CREATE INDEX b_idx ON contacts(updated_at);",
          },
        ],
        path: targetPath,
      },
      PROFILE_CONTEXT,
      { workspaceRoot: tempDir }
    );

    expect(await readFile(targetPath, "utf8")).toBe(
      "CREATE INDEX a_idx ON interactions(contact_id);\nCREATE INDEX b_idx ON contacts(updated_at);\n\nCREATE TABLE reminders (id TEXT);\n"
    );
  });

  test("edit_file recovers CSS whose attribute quotes were dropped", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-edit-"));
    const targetPath = path.join(tempDir, "ui.css");

    const rule =
      '[data-plugin-id="personal-crm"] .crm-history-row span { margin-left: 4px; }';

    await writeFile(targetPath, `.a { color: red; }\n${rule}\n`, "utf8");

    await runEditFile(
      {
        edits: [
          {
            newText: `${rule}\n[data-plugin-id="personal-crm"] .crm-reminder { gap: 4px; }`,
            oldText:
              "[data-plugin-id=personal-crm] .crm-history-row span { margin-left: 4px; }",
          },
        ],
        path: targetPath,
      },
      PROFILE_CONTEXT,
      { workspaceRoot: tempDir }
    );

    expect(await readFile(targetPath, "utf8")).toBe(
      `.a { color: red; }\n${rule}\n[data-plugin-id="personal-crm"] .crm-reminder { gap: 4px; }\n`
    );
  });

  test("edit_file unescapes newText when oldText was double-escaped", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-edit-"));
    const targetPath = path.join(tempDir, "note.txt");
    await writeFile(targetPath, 'one\nsay "hi"\nthree\n', "utf8");

    await runEditFile(
      {
        edits: [
          { newText: 'two\\nsay \\"bye\\"', oldText: 'one\\nsay \\"hi\\"' },
        ],
        path: targetPath,
      },
      PROFILE_CONTEXT,
      { workspaceRoot: tempDir }
    );

    expect(await readFile(targetPath, "utf8")).toBe('two\nsay "bye"\nthree\n');
  });

  test("edit_file still rejects a loose match that is ambiguous", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-edit-"));
    const targetPath = path.join(tempDir, "ui.css");

    const source =
      "[data-id=\"a\"] .row { gap: 1px; }\n[data-id='a'] .row { gap: 1px; }\n";

    await writeFile(targetPath, source, "utf8");

    await expect(
      runEditFile(
        {
          edits: [{ newText: "x", oldText: "[data-id=a] .row { gap: 1px; }" }],
          path: targetPath,
        },
        PROFILE_CONTEXT,
        { workspaceRoot: tempDir }
      )
    ).rejects.toThrow();
    expect(await readFile(targetPath, "utf8")).toBe(source);
  });

  test("edit_file preserves a UTF-8 BOM", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-edit-"));
    const targetPath = path.join(tempDir, "note.txt");
    await writeFile(targetPath, "\uFEFFhello old", "utf8");

    await runEditFile(
      { edits: [{ newText: "new", oldText: "old" }], path: targetPath },
      PROFILE_CONTEXT,
      { workspaceRoot: tempDir }
    );

    const result = await readFile(targetPath);
    expect(result.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    expect(result.toString("utf8")).toBe("\uFEFFhello new");
  });

  test.each([
    {
      content: "  old\nold\n",
      edits: [{ newText: "new\n", oldText: "  old\n" }],
      expected: "new\nold\n",
      name: "keeps indentation and boundary newlines in oldText",
    },
    {
      content: "😀 Ａ ﬁ \u201Bhi\u201F \u2212 \u2009x\n",
      edits: [{ newText: "done", oldText: "A fi 'hi\" -  x" }],
      expected: "😀 done\n",
      name: "matches compatibility Unicode and emoji offsets",
    },
    {
      content: "keep “this”  \nleft “quote” old  \nnext Ａ  \nkeep ‘that’\t\n",
      edits: [
        { newText: "new", oldText: "old" },
        { newText: "B", oldText: "A" },
      ],
      expected: 'keep “this”  \nleft "quote" new\nnext B\nkeep ‘that’\t\n',
      name: "normalizes only touched lines in mixed exact and fuzzy edits",
    },
    {
      content: "keep  \nＡ and Ｂ  \ntail\t\n",
      edits: [
        { newText: "one", oldText: "A" },
        { newText: "two", oldText: "B" },
      ],
      expected: "keep  \none and two\ntail\t\n",
      name: "merges two replacements touching the same normalized line",
    },
    {
      content: 'same “text”  \nsame "text"\t\nＡ\n',
      edits: [{ newText: "B", oldText: "A" }],
      expected: 'same “text”  \nsame "text"\t\nB\n',
      name: "preserves the right duplicate normalized line",
    },
    {
      content: "before\rold\rafter\r",
      edits: [{ newText: "new", oldText: "before\nold" }],
      expected: "new\nafter\n",
      name: "normalizes lone CR to LF",
    },
    {
      content: "first\r\nold\nlast\n",
      edits: [{ newText: "new", oldText: "old" }],
      expected: "first\r\nnew\r\nlast\r\n",
      name: "uses the first newline style for a mixed-ending file",
    },
    {
      content: "one two",
      edits: [
        { newText: "one", oldText: "one" },
        { newText: "three", oldText: "two" },
      ],
      expected: "one three",
      name: "permits unchanged entries when the batch changes content",
    },
    {
      content: "\t",
      edits: [{ newText: " ", oldText: "\t" }],
      expected: " ",
      name: "matches whitespace-only oldText exactly",
    },
  ])("edit_file $name", async ({ content, edits, expected }) => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-edit-"));
    const targetPath = path.join(tempDir, "note.txt");
    await writeFile(targetPath, content);
    await runEditFile(
      { edits: [...edits], path: targetPath },
      PROFILE_CONTEXT,
      {
        workspaceRoot: tempDir,
      }
    );
    expect(await readFile(targetPath, "utf8")).toBe(expected);
  });

  test.each([
    {
      content: "one two three",
      edits: [{ newText: "-", oldText: " " }],
      name: "rejects ambiguous whitespace-only searches",
    },
    {
      content: "Ａ A",
      edits: [{ newText: "B", oldText: "A" }],
      name: "rejects normalized duplicates even with one exact match",
    },
    {
      content: "ＡＢＣ",
      edits: [
        { newText: "x", oldText: "AB" },
        { newText: "y", oldText: "BC" },
      ],
      name: "rejects overlapping fuzzy matches",
    },
    {
      content: "old\r\nline",
      edits: [{ newText: "old\r\nline", oldText: "old\nline" }],
      name: "rejects a no-op after newline normalization",
    },
    {
      content: "Ａ present",
      edits: [
        { newText: "B", oldText: "A" },
        { newText: "new", oldText: "missing" },
      ],
      name: "rejects a missing edit without applying valid siblings",
    },
    {
      content: "old",
      edits: [{ newText: "new", oldText: "" }],
      name: "rejects empty oldText",
    },
  ])("edit_file $name without writing", async ({ content, edits }) => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-edit-"));
    const targetPath = path.join(tempDir, "note.txt");
    await writeFile(targetPath, content);
    await expect(
      runEditFile({ edits: [...edits], path: targetPath }, PROFILE_CONTEXT, {
        workspaceRoot: tempDir,
      })
    ).rejects.toThrow();
    expect(await readFile(targetPath, "utf8")).toBe(content);
  });

  test.each([
    ["image/png", "89504e470d0a1a0a0000000d49484452"],
    ["image/jpeg", "ffd8ffe000104a4649460001"],
    ["image/gif", "47494638396101000100"],
    ["image/webp", "52494646100000005745425056503820"],
  ])(
    "read_file detects %s from bytes, independent of filename",
    async (mediaType, hex) => {
      tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-read-image-"));
      const bytes = Buffer.from(hex, "hex");
      await writeFile(path.join(tempDir, "image.bin"), bytes);

      const result = await runReadFile(
        { limit: 1, offset: 100, path: "image.bin" },
        PROFILE_CONTEXT,
        { workspaceRoot: tempDir }
      );

      expect(result.images).toEqual([
        { data: bytes.toString("base64"), mediaType },
      ]);
      expect(result.bytesRead).toBe(bytes.length);
      expect(result.content).not.toContain(bytes.toString("base64"));
      expect(result.totalLines).toBe(0);
    }
  );

  test("read_file rejects images above the attachment size limit", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-read-image-"));
    const bytes = Buffer.alloc(5 * 1024 * 1024 + 1);
    Buffer.from("89504e470d0a1a0a", "hex").copy(bytes);
    await writeFile(path.join(tempDir, "large.png"), bytes);
    await expect(
      runReadFile({ path: "large.png" }, PROFILE_CONTEXT, {
        workspaceRoot: tempDir,
      })
    ).rejects.toThrow();
  });

  test("read_file reads an existing file", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-read-"));
    const targetPath = path.join(tempDir, "sample.txt");
    await writeFile(targetPath, "hello world", "utf8");

    const result = await runReadFile({ path: targetPath }, PROFILE_CONTEXT, {
      workspaceRoot: tempDir,
    });

    expect(result.path).toBe(await realpath(targetPath));
    expect(result.content).toBe("hello world");
    expect(result.bytesRead).toBe(11);
    expect(result.startLine).toBe(1);
    expect(result.endLine).toBe(1);
    expect(result.totalLines).toBe(1);
    expect(result.truncated).toBe(false);
  });

  test("published skill reads use the host callback and keep line limits", async () => {
    const reads: Array<[string, string]> = [];
    const reference = "published-skill://publication%2Fa/references/a%20b.md";

    const context = {
      ...PROFILE_CONTEXT,
      readPublishedSkillFile: (id: string, filePath: string) => {
        reads.push([id, filePath]);

        return Promise.resolve(Buffer.from("First\nSecond\nThird"));
      },
    };

    const result = await runReadFile(
      { limit: 1, offset: 2, path: reference },
      context
    );

    await runReadFile({ path: reference }, context);

    expect(reads).toEqual([
      ["publication/a", "references/a b.md"],
      ["publication/a", "references/a b.md"],
    ]);
    expect(result).toMatchObject({
      bytesRead: 6,
      content: "Second",
      endLine: 2,
      path: reference,
      startLine: 2,
      totalLines: 3,
      truncated: true,
    });
    setDefaultFileGuardOptions({ maxFileBytes: 2 });

    try {
      await expect(
        runReadFile({ path: reference }, context)
      ).rejects.toMatchObject({ code: "TOO_LARGE" });
    } finally {
      setDefaultFileGuardOptions({});
    }
  });

  test("published skill reads deny missing context and ambiguous references before host reads", async () => {
    let reads = 0;

    const readPublishedSkillFile = () => {
      reads += 1;

      return Promise.resolve(Buffer.from("unused"));
    };

    for (const input of [
      { path: "published-skill://pub" },
      { path: "published-skill://%zz/SKILL.md" },
      { path: "published-skill://pub/config.ini" },
    ]) {
      await expect(
        runReadFile(input, { ...PROFILE_CONTEXT, readPublishedSkillFile })
      ).rejects.toThrow();
    }

    await expect(
      runReadFile({ path: "published-skill://pub/SKILL.md" }, PROFILE_CONTEXT)
    ).rejects.toThrow();
    await expect(
      runReadFile(
        { path: "published-skill://pub/SKILL.md" },
        { readPublishedSkillFile, workspaceRoot: "/tmp" }
      )
    ).rejects.toThrow();
    expect(reads).toBe(0);
  });

  test("published skill bytes use image detection and propagate host errors", async () => {
    const image = Buffer.from("89504e470d0a1a0a", "hex");

    const result = await runReadFile(
      { path: "published-skill://pub/image.bin" },
      {
        ...PROFILE_CONTEXT,
        readPublishedSkillFile: () => Promise.resolve(image),
      }
    );

    expect(result.images).toEqual([
      { data: image.toString("base64"), mediaType: "image/png" },
    ]);
    expect(result.bytesRead).toBe(image.length);
    expect(result.path).toBe("published-skill://pub/image.bin");
    const failure = new Error("Unavailable");
    await expect(
      runReadFile(
        { path: "published-skill://pub/file.bin" },
        {
          ...PROFILE_CONTEXT,
          readPublishedSkillFile: () => Promise.reject(failure),
        }
      )
    ).rejects.toBe(failure);
  });

  test("published skill Word files use decoded extensions and bypass local memory", async () => {
    const bytes = await readFile(
      path.join(import.meta.dir, "..", "__fixtures__", "sample.docx")
    );

    const refuseLocalMemory = () => {
      throw new Error("Local memory must not access parent assets");
    };

    const result = await runReadFile(
      { path: "published-skill://pub/report%2Edocx" },
      {
        ...PROFILE_CONTEXT,
        memoryFiles: {
          read: refuseLocalMemory,
          remove: refuseLocalMemory,
          write: refuseLocalMemory,
        },
        readPublishedSkillFile: () => Promise.resolve(bytes),
      }
    );

    expect(result.content).toContain("Laporan Mingguan");
    expect(result.content).toContain("**teks tebal**");
    expect(result.path).toBe("published-skill://pub/report%2Edocx");
  });

  test("write_file refuses Word extensions instead of faking a document", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-write-"));

    await expect(
      runWriteFile(
        {
          content: "<html><body>hi</body></html>",
          path: path.join(tempDir, "laporan.docx"),
        },
        PROFILE_CONTEXT,
        { workspaceRoot: tempDir }
      )
    ).rejects.toThrow(/write_docx/);

    await expect(
      runWriteFile(
        {
          content: "<html><body>hi</body></html>",
          path: path.join(tempDir, "laporan.doc"),
        },
        PROFILE_CONTEXT,
        { workspaceRoot: tempDir }
      )
    ).rejects.toThrow(/write_docx/);
  });

  test("file tools refuse skills/* paths when forbidProfileSkillMarkdownWrites", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-skill-md-"));
    await mkdir(path.join(tempDir, "skills", "notes", "docs"), {
      recursive: true,
    });
    await writeFile(
      path.join(tempDir, "skills", "notes", "SKILL.md"),
      "---\nname: notes\ndescription: Notes.\n---\n\nBody.\n",
      "utf8"
    );
    await writeFile(
      path.join(tempDir, "skills", "notes", "docs", "notes.md"),
      "nested\n",
      "utf8"
    );

    const context = {
      ...PROFILE_CONTEXT,
      forbidProfileSkillMarkdownWrites: true,
    };

    await expect(
      runWriteFile(
        {
          content: "---\nname: notes\ndescription: x\n---\n",
          path: "skills/notes/SKILL.md",
        },
        context,
        { workspaceRoot: tempDir }
      )
    ).rejects.toThrow(/Use skill_manage/);

    await expect(
      runWriteFile(
        { content: "changed", path: "skills/notes/docs/notes.md" },
        context,
        {
          workspaceRoot: tempDir,
        }
      )
    ).rejects.toThrow(/Use skill_manage/);

    await expect(
      runEditFile(
        {
          edits: [{ newText: "changed", oldText: "nested" }],
          path: "skills/notes/docs/notes.md",
        },
        context,
        { workspaceRoot: tempDir }
      )
    ).rejects.toThrow(/Use skill_manage/);

    await expect(
      runDeleteFile({ path: "skills/notes/docs/notes.md" }, context, {
        workspaceRoot: tempDir,
      })
    ).rejects.toThrow(/Use skill_manage/);

    await expect(
      runWriteDocx(
        { markdown: "# hi", path: "skills/notes/notes.docx" },
        context,
        { workspaceRoot: tempDir }
      )
    ).rejects.toThrow(/Use skill_manage/);

    expect(
      await readFile(
        path.join(tempDir, "skills", "notes", "docs", "notes.md"),
        "utf8"
      )
    ).toBe("nested\n");
  });

  test("file tools refuse memory files when forbidMemoryWrites", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-cognito-mem-"));
    await mkdir(path.join(tempDir, "memory-archive"), { recursive: true });
    await writeFile(path.join(tempDir, "MEMORY.md"), "remembered\n", "utf8");
    await writeFile(
      path.join(tempDir, "memory-archive", "2026-09.md"),
      "archived\n",
      "utf8"
    );
    const context = { ...PROFILE_CONTEXT, forbidMemoryWrites: true };

    await expect(
      runWriteFile({ content: "learned", path: "MEMORY.md" }, context, {
        workspaceRoot: tempDir,
      })
    ).rejects.toThrow(/cognito/i);

    await expect(
      runEditFile(
        {
          edits: [{ newText: "changed", oldText: "remembered" }],
          path: "MEMORY.md",
        },
        context,
        { workspaceRoot: tempDir }
      )
    ).rejects.toThrow(/cognito/i);

    await expect(
      runDeleteFile({ path: "MEMORY.md" }, context, { workspaceRoot: tempDir })
    ).rejects.toThrow(/cognito/i);

    await expect(
      runWriteFile(
        { content: "learned", path: "memory-archive/2026-09.md" },
        context,
        { workspaceRoot: tempDir }
      )
    ).rejects.toThrow(/cognito/i);

    await expect(
      runWriteDocx({ markdown: "# hi", path: "MEMORY.docx" }, context, {
        workspaceRoot: tempDir,
      })
    ).resolves.toBeDefined();

    expect(await readFile(path.join(tempDir, "MEMORY.md"), "utf8")).toBe(
      "remembered\n"
    );
  });

  test("forbidMemoryWrites leaves ordinary workspace files writable", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-cognito-ok-"));
    await mkdir(path.join(tempDir, "memory-archive"), { recursive: true });
    await mkdir(path.join(tempDir, "notes"), { recursive: true });
    const context = { ...PROFILE_CONTEXT, forbidMemoryWrites: true };

    // Only MEMORY.md at the workspace root and memory-archive/YYYY-MM.md are
    // memory. A same-named file one directory down is an ordinary artifact.
    await runWriteFile({ content: "mine", path: "notes/MEMORY.md" }, context, {
      workspaceRoot: tempDir,
    });
    await runWriteFile(
      { content: "index", path: "memory-archive/index.md" },
      context,
      { workspaceRoot: tempDir }
    );

    expect(
      await readFile(path.join(tempDir, "notes", "MEMORY.md"), "utf8")
    ).toBe("mine");
    expect(
      await readFile(path.join(tempDir, "memory-archive", "index.md"), "utf8")
    ).toBe("index");
  });

  test("a local CLI chat's file tools work in its folder, where memory, attachment and artifact names are project files", async () => {
    configDir = await mkdtemp(path.join(os.tmpdir(), "nakama-cli-config-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;
    tempDir = await realpath(
      await mkdtemp(path.join(os.tmpdir(), "nakama-cli-folder-"))
    );
    await mkdir(path.join(tempDir, "artifacts"), { recursive: true });
    await writeFile(path.join(tempDir, "artifacts", "old.html"), "old", "utf8");

    const cli = {
      ...PROFILE_CONTEXT,
      channel: "cli" as const,
      codingWorkspaceRoot: tempDir,
      forbidArtifactFileWrites: true,
      forbidMemoryWrites: true,
      forbidProfileSkillMarkdownWrites: true,
    };

    for (const file of [
      "src/app.ts",
      ".agents/skills/release/SKILL.md",
      "MEMORY.md",
      "attachments/notes.txt",
      "artifacts/new.html",
    ]) {
      await runWriteFile({ content: "project", path: file }, cli);
      expect(await readFile(path.join(tempDir, file), "utf8")).toBe("project");
    }

    await runDeleteFile({ path: "artifacts/old.html" }, cli);
    expect(await readdir(path.join(tempDir, "artifacts"))).toEqual([
      "new.html",
    ]);

    const found = await runSearchFiles({ query: "project" }, cli);
    expect(found.root).toBe(tempDir);
    expect(found.matches.map((match) => match.file)).toContain(
      path.join("src", "app.ts")
    );

    // No allowed folder, or a channel that is not the local CLI: the profile.
    const soulDir = getProfileSoulDir("org_test", "profile_test");
    await mkdir(soulDir, { recursive: true });

    for (const context of [
      { ...PROFILE_CONTEXT, channel: "cli" as const },
      {
        ...PROFILE_CONTEXT,
        channel: "web" as const,
        codingWorkspaceRoot: tempDir,
      },
    ]) {
      await runWriteFile(
        { content: context.channel, path: "home.txt" },
        context
      );
      expect(await readFile(path.join(soulDir, "home.txt"), "utf8")).toBe(
        context.channel
      );
    }

    expect(await readdir(tempDir)).not.toContain("home.txt");

    // The profile's own files stay readable by full path.
    const soulFile = path.join(await realpath(soulDir), "home.txt");
    expect((await runReadFile({ path: soulFile }, cli)).content).toBe("web");
  });

  test.skipIf(process.platform !== "win32")(
    "forbidMemoryWrites refuses memory file names in any casing on Windows",
    async () => {
      tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-cognito-case-"));
      const context = { ...PROFILE_CONTEXT, forbidMemoryWrites: true };

      // MEMORY.md does not exist yet, so nothing canonicalises the caller's
      // casing, and NTFS would create the one file memory is read from.
      for (const target of [
        "memory.md",
        "Memory.MD",
        "MEMORY-ARCHIVE/2026-09.md",
        "memory-archive/2026-09.MD",
      ]) {
        await expect(
          runWriteFile({ content: "learned", path: target }, context, {
            workspaceRoot: tempDir,
          })
        ).rejects.toThrow(/cognito/i);
      }

      expect(await readdir(tempDir)).toEqual([]);

      await runWriteFile(
        { content: "mine", path: "notes/memory.md" },
        context,
        {
          workspaceRoot: tempDir,
        }
      );
      expect(
        await readFile(path.join(tempDir, "notes", "memory.md"), "utf8")
      ).toBe("mine");
    }
  );

  test("memory files stay writable when forbidMemoryWrites is unset", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-cognito-off-"));

    await runWriteFile(
      { content: "learned", path: "MEMORY.md" },
      PROFILE_CONTEXT,
      { workspaceRoot: tempDir }
    );

    expect(await readFile(path.join(tempDir, "MEMORY.md"), "utf8")).toBe(
      "learned"
    );
  });

  test("write_file, edit_file, and delete_file refuse skills/*/tool.js and tool.ts", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-skill-tool-"));
    await mkdir(path.join(tempDir, "skills", "notes"), { recursive: true });

    await expect(
      runWriteFile(
        { content: "export default {};", path: "skills/notes/tool.js" },
        PROFILE_CONTEXT,
        { workspaceRoot: tempDir }
      )
    ).rejects.toThrow(/tool\.js.*Phase 1/);

    await expect(
      runWriteFile(
        { content: "export default {};", path: "skills/notes/tool.ts" },
        PROFILE_CONTEXT,
        { workspaceRoot: tempDir }
      )
    ).rejects.toThrow(/tool\.ts.*Phase 1/);

    await writeFile(
      path.join(tempDir, "skills", "notes", "tool.js"),
      "export default {};",
      "utf8"
    );

    await expect(
      runEditFile(
        {
          edits: [
            {
              newText: "export default { x: 1 };",
              oldText: "export default {};",
            },
          ],
          path: "skills/notes/tool.js",
        },
        PROFILE_CONTEXT,
        { workspaceRoot: tempDir }
      )
    ).rejects.toThrow(/tool\.js.*Phase 1/);

    await expect(
      runDeleteFile({ path: "skills/notes/tool.js" }, PROFILE_CONTEXT, {
        workspaceRoot: tempDir,
      })
    ).rejects.toThrow(/tool\.js.*Phase 1/);
  });

  test.skipIf(process.platform !== "win32")(
    "file tools refuse NTFS stream names that alias protected files on Windows",
    async () => {
      tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-skill-tool-ads-"));
      await mkdir(path.join(tempDir, "skills", "notes"), { recursive: true });

      // NTFS writes `tool.js::$DATA` to tool.js itself, and `notes 10:30.md`
      // to a hidden stream of a file named `notes 10`.
      for (const target of [
        "skills/notes/tool.js::$DATA",
        "skills/notes/tool.ts::$DATA",
        "notes 10:30.md",
      ]) {
        await expect(
          runWriteFile(
            { content: "export default {};", path: target },
            PROFILE_CONTEXT,
            { workspaceRoot: tempDir }
          )
        ).rejects.toMatchObject({ code: "SPECIAL_FILE" });
      }

      await expect(
        runWriteFile(
          { content: "learned", path: "MEMORY.md::$DATA" },
          { ...PROFILE_CONTEXT, forbidMemoryWrites: true },
          { workspaceRoot: tempDir }
        )
      ).rejects.toMatchObject({ code: "SPECIAL_FILE" });
      expect(await readdir(path.join(tempDir, "skills", "notes"))).toEqual([]);
      expect(await readdir(tempDir)).toEqual(["skills"]);

      await runWriteFile(
        { content: "plain", path: "skills/notes/helper.md" },
        PROFILE_CONTEXT,
        { workspaceRoot: tempDir }
      );
      expect(
        await readFile(
          path.join(tempDir, "skills", "notes", "helper.md"),
          "utf8"
        )
      ).toBe("plain");
    }
  );

  test("write_docx produces a real Word archive that reads back as markdown", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-docx-"));
    const targetPath = path.join(tempDir, "laporan.docx");

    const result = await runWriteDocx(
      {
        markdown:
          "# Laporan\n\nSkor **79** dari 100.\n\n| A | B |\n| - | - |\n| 1 | 2 |\n",
        path: targetPath,
      },
      PROFILE_CONTEXT,
      { workspaceRoot: tempDir }
    );

    const bytes = await readFile(result.path);
    // A real .docx is a ZIP archive: local file header magic `PK\x03\x04`.
    expect(bytes.subarray(0, 4).toString("hex")).toBe("504b0304");

    const markdown = await convertDocxToMarkdown(bytes);
    expect(markdown).toContain("# Laporan");
    expect(markdown).toContain("**79**");
    expect(markdown).toContain("| 1");
  });

  test("write_docx does not overwrite an existing artifact", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-docx-"));
    await mkdir(path.join(tempDir, "artifacts"), { recursive: true });

    const first = await runWriteDocx(
      { markdown: "# Pertama", path: "artifacts/laporan.docx" },
      PROFILE_CONTEXT,
      { workspaceRoot: tempDir }
    );

    const second = await runWriteDocx(
      { markdown: "# Kedua", path: "artifacts/laporan.docx" },
      PROFILE_CONTEXT,
      { workspaceRoot: tempDir }
    );

    expect(second.path).not.toBe(first.path);
    expect(path.basename(second.path)).toMatch(
      /^laporan-\d{4}-\d{2}-\d{2}\.docx$/
    );
    expect(await convertDocxToMarkdown(await readFile(first.path))).toContain(
      "# Pertama"
    );
    expect(await convertDocxToMarkdown(await readFile(second.path))).toContain(
      "# Kedua"
    );
  });

  test("write_docx rejects a non-.docx path", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-docx-"));

    await expect(
      runWriteDocx(
        { markdown: "# Hi", path: path.join(tempDir, "laporan.txt") },
        PROFILE_CONTEXT,
        { workspaceRoot: tempDir }
      )
    ).rejects.toThrow(/\.docx/);
  });

  test("read_file converts a .docx to markdown instead of decoding it as utf-8", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-read-"));
    const targetPath = path.join(tempDir, "laporan.docx");
    await copyFile(
      path.join(import.meta.dir, "..", "__fixtures__", "sample.docx"),
      targetPath
    );

    const result = await runReadFile({ path: targetPath }, PROFILE_CONTEXT, {
      workspaceRoot: tempDir,
    });

    expect(result.content).toContain("Laporan Mingguan");
    expect(result.content).toContain("**teks tebal**");
  });

  test("read_file resolves relative paths from profile workspace", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-read-"));
    await writeFile(path.join(tempDir, "notes.txt"), "relative", "utf8");

    const result = await runReadFile({ path: "notes.txt" }, PROFILE_CONTEXT, {
      workspaceRoot: tempDir,
    });

    expect(result.path).toBe(path.join(await realpath(tempDir), "notes.txt"));
    expect(result.content).toBe("relative");
  });

  test("read_file refuses custom tool modules for a member", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-read-"));
    configDir = await mkdtemp(path.join(os.tmpdir(), "nakama-config-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;

    const toolsDir = path.join(
      configDir,
      "orgs",
      PROFILE_CONTEXT.orgId,
      "tools"
    );

    await mkdir(toolsDir, { recursive: true });

    const targetPath = path.join(toolsDir, "echo.js");
    await writeFile(targetPath, "export async function run() {}", "utf8");

    await expect(
      runReadFile(
        { path: targetPath },
        { ...PROFILE_CONTEXT, orgRole: "member" },
        {
          workspaceRoot: tempDir,
        }
      )
    ).rejects.toBeInstanceOf(PathGuardError);
  });

  test("read_file allows custom tool modules for an org admin", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-read-"));
    configDir = await mkdtemp(path.join(os.tmpdir(), "nakama-config-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;

    const toolsDir = path.join(
      configDir,
      "orgs",
      PROFILE_CONTEXT.orgId,
      "tools"
    );

    await mkdir(toolsDir, { recursive: true });

    const targetPath = path.join(toolsDir, "echo.js");
    await writeFile(targetPath, "export async function run() {}", "utf8");

    const result = await runReadFile(
      { path: targetPath },
      { ...PROFILE_CONTEXT, orgRole: "admin" },
      { workspaceRoot: tempDir }
    );

    expect(result.path).toBe(await realpath(targetPath));
    expect(result.content).toContain("export async function run");
  });

  test("system skills and references are readable but remain protected", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-read-"));
    configDir = await mkdtemp(path.join(os.tmpdir(), "nakama-config-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;
    const skillDir = path.join(getGlobalSkillsDir(), "installer");
    await mkdir(path.join(skillDir, "references"), { recursive: true });
    const skillPath = path.join(skillDir, "SKILL.md");
    await writeFile(skillPath, "instructions");
    await writeFile(path.join(skillDir, "references/guide.md"), "instructions");
    const options = { workspaceRoot: tempDir };

    for (const input of [
      { path: skillPath },
      { path: path.join(skillDir, "references/guide.md") },
    ]) {
      const result = await runReadFile(input, PROFILE_CONTEXT, options);
      expect(result.content).toBe("instructions");
    }

    await expect(
      runWriteFile(
        { content: "changed", path: skillPath },
        PROFILE_CONTEXT,
        options
      )
    ).rejects.toBeInstanceOf(PathGuardError);

    const outsidePath = path.join(configDir, "private.txt");
    await writeFile(outsidePath, "private");
    await symlink(outsidePath, path.join(skillDir, "escape.md"));

    for (const target of [
      outsidePath,
      path.join(skillDir, "escape.md"),
      path.join(skillDir, "../../../private.txt"),
    ]) {
      await expect(
        runReadFile({ path: target }, PROFILE_CONTEXT, options)
      ).rejects.toBeInstanceOf(PathGuardError);
    }
  });

  test("read_file supports offset and limit", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-read-"));
    const targetPath = path.join(tempDir, "lines.txt");
    await writeFile(targetPath, "one\ntwo\nthree\nfour", "utf8");

    const result = await runReadFile(
      { limit: 2, offset: 2, path: targetPath },
      PROFILE_CONTEXT,
      { workspaceRoot: tempDir }
    );

    expect(result.content).toBe("two\nthree");
    expect(result.startLine).toBe(2);
    expect(result.endLine).toBe(3);
    expect(result.totalLines).toBe(4);
    expect(result.truncated).toBe(true);
  });

  test("requires profileId", async () => {
    await expect(
      runWriteFile({ content: "x", path: "a.txt" }, {})
    ).rejects.toThrow("orgId and profileId are required.");
    await expect(runReadFile({ path: "a.txt" }, {})).rejects.toThrow(
      "orgId and profileId are required."
    );
    await expect(
      runEditFile(
        { edits: [{ newText: "y", oldText: "x" }], path: "a.txt" },
        {}
      )
    ).rejects.toThrow("orgId and profileId are required.");
  });

  test("write_file ignores a stray cwd and writes under the workspace", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-sec-"));
    // Models send a guessed cwd even though the schema has none.
    const input = { content: "OK", cwd: "/etc", path: "safe.txt" };

    await runWriteFile(input, PROFILE_CONTEXT, { workspaceRoot: tempDir });

    expect(await readFile(path.join(tempDir, "safe.txt"), "utf8")).toBe("OK");
  });

  test("edit_file rejects oversized replacement result", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-sec-"));
    setDefaultFileGuardOptions({ maxFileBytes: 100 });
    const targetPath = path.join(tempDir, "small.txt");
    await writeFile(targetPath, "small", "utf8");

    await expect(
      runEditFile(
        {
          edits: [{ newText: "A".repeat(200), oldText: "small" }],
          path: targetPath,
        },
        PROFILE_CONTEXT,
        { workspaceRoot: tempDir }
      )
    ).rejects.toThrow(PathGuardError);
  });

  for (const [name, blockedPath] of [
    [
      "path traversal via ../",
      (root: string) => path.join(root, "../../../etc/nakama-exploit-test"),
    ],
    ["absolute path outside allowed dirs", () => "/etc/nakama-should-fail"],
    ["home directory expansion", () => "~/.ssh/nakama-test"],
    ["null byte in path", (root: string) => path.join(root, "safe.txt\0.sh")],
    ["special filesystem path", () => "/dev/null"],
  ] as const) {
    test(`file tools reject ${name}`, async () => {
      tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-sec-"));
      const target = blockedPath(tempDir);
      const opts = { workspaceRoot: tempDir };

      await expect(
        runWriteFile({ content: "x", path: target }, PROFILE_CONTEXT, opts)
      ).rejects.toThrow(PathGuardError);
      await expect(
        runReadFile({ path: target }, PROFILE_CONTEXT, opts)
      ).rejects.toThrow(PathGuardError);
      await expect(
        runDeleteFile({ path: target }, PROFILE_CONTEXT, opts)
      ).rejects.toThrow(PathGuardError);
      await expect(
        runEditFile(
          { edits: [{ newText: "y", oldText: "x" }], path: target },
          PROFILE_CONTEXT,
          opts
        )
      ).rejects.toThrow(PathGuardError);
    });
  }

  test("write_file and read_file reject oversized content", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-sec-"));
    setDefaultFileGuardOptions({ maxFileBytes: 100 });
    const targetPath = path.join(tempDir, "big.txt");
    const opts = { workspaceRoot: tempDir };

    await expect(
      runWriteFile(
        { content: "A".repeat(200), path: targetPath },
        PROFILE_CONTEXT,
        opts
      )
    ).rejects.toThrow(PathGuardError);

    await writeFile(targetPath, "A".repeat(200), "utf8");
    await expect(
      runReadFile({ path: targetPath }, PROFILE_CONTEXT, opts)
    ).rejects.toThrow(PathGuardError);
  });

  test("read_file rejects missing file, directory, and config.ini", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "nakama-read-sec-"));
    const opts = { workspaceRoot: tempDir };
    const configPath = path.join(tempDir, "config.ini");
    await writeFile(configPath, "secret=value", "utf8");

    await expect(
      runReadFile(
        { path: path.join(tempDir, "missing.txt") },
        PROFILE_CONTEXT,
        opts
      )
    ).rejects.toThrow("File not found");
    await expect(
      runReadFile({ path: tempDir }, PROFILE_CONTEXT, opts)
    ).rejects.toThrow("Path is not a file");
    await expect(
      runReadFile({ path: configPath }, PROFILE_CONTEXT, opts)
    ).rejects.toThrow(PathGuardError);
    await expect(
      runReadFile({ path: "/etc/nakama-should-fail" }, PROFILE_CONTEXT, opts)
    ).rejects.toThrow(/relative path under the active profile workspace/i);
  });

  test("a session with no app user writes artifacts where it always did", async () => {
    configDir = await mkdtemp(path.join(os.tmpdir(), "nakama-appuser-"));
    process.env.NAKAMA_CONFIG_DIR = configDir;

    const profileRoot = getProfileSoulDir(
      PROFILE_CONTEXT.orgId,
      PROFILE_CONTEXT.profileId
    );

    const context = buildToolExecutionContext(PROFILE_CONTEXT);

    const result = await runWriteDocx(
      { markdown: "# Shared", path: "artifacts/shared.docx" },
      context
    );

    expect(result.path).toBe(
      await realpath(path.join(profileRoot, "artifacts", "shared.docx"))
    );
  });
});
