import { expect, test } from "bun:test";
import { cp, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { canaryBin } from "../../../scripts/bun-canary";
import { rules } from "./index";

const ROOT = resolve(import.meta.dirname, "../../..");

type Sample = {
  /** Where the code lives; a rule reads the path to know if it applies. */
  at: string;
  /** Shapes that shipped as a bug, one finding each. */
  bad: string[];
  /** The fixed shapes. */
  good: string[];
};

const server = "apps/server/src/x.ts";

const db = "packages/db/src/x.ts";

const web = "apps/web/src/x.tsx";

const samples: Record<keyof typeof rules, Sample> = {
  "bounded-body": {
    at: server,
    bad: ["await response.json();", "await upstream.arrayBuffer();"],
    good: ["await readBoundedBody(response, 1024);", "await c.req.json();"],
  },
  "bounded-module-map": {
    at: server,
    bad: ["const seen = new Map(); export const add = (k) => seen.set(k, 1);"],
    good: [
      "const seen = new Map(); export const add = (k) => { seen.delete(k); seen.set(k, 1); };",
      "export function f() { const seen = new Map(); seen.set(1, 1); return seen; }",
    ],
  },
  "bounded-unzip": {
    at: server,
    bad: ["unzipSync(bytes);"],
    good: ["unzipSync(bytes, { filter });"],
  },
  "config-write-in-lock": {
    at: server,
    bad: ["await writeParsedConfigIni(global, sections);"],
    good: [
      "await withUserConfigSaveLock(async () => { await writeParsedConfigIni(global, sections); });",
    ],
  },
  "content-disposition-helper": {
    at: server,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: linted source text
    bad: ['const h = `attachment; filename="${name}"`;'],
    good: ['const h = contentDisposition("attachment", name);'],
  },
  "cut-text-whole": {
    at: server,
    bad: ["title.slice(0, MAX_TITLE_CHARS);", "text.slice(0, 200);"],
    good: [
      "title.slice(0, cutIndex(title, MAX_TITLE_CHARS));",
      "rows.slice(0, limit);",
      "text.slice(0, 1);",
    ],
  },
  "fetch-needs-signal": {
    at: server,
    bad: ["await fetch(url);", 'await fetchImpl(url, { method: "POST" });'],
    good: [
      "await fetch(url, { signal: AbortSignal.timeout(1000) });",
      "await fetch(url, { ...init });",
      "await channel.fetch(id);",
    ],
  },
  "forwarded-header-helper": {
    at: server,
    bad: ['c.req.header("x-forwarded-for");'],
    good: ["clientIp(c);"],
  },
  "kill-escalates": {
    at: server,
    bad: ["child.kill();"],
    good: ["await killProcessTree(child);", "process.kill(pid);"],
  },
  "multi-write-transaction": {
    at: db,
    bad: ["function save() { a.run(1); b.run(2); }"],
    good: [
      "function save() { db.transaction(() => { a.run(1); b.run(2); })(); }",
      "function save() { a.run(1); }",
    ],
  },
  "link-button-not-native": {
    at: web,
    bad: ['const x = <Button render={<Link to="/" />}>Home</Button>;'],
    good: [
      'const x = <Button nativeButton={false} render={<Link to="/" />}>Home</Button>;',
      "const x = <Button onClick={open}>Open</Button>;",
    ],
  },
  "mutation-updates-cache": {
    at: web,
    bad: ["useMutation({ mutationFn: save });"],
    good: [
      "useMutation({ mutationFn: save, onSuccess: () => invalidateQueries(client, key) });",
    ],
  },
  "no-content-trim": {
    at: server,
    bad: ["z.object({ content: z.string().trim() });"],
    good: [
      "z.object({ content: z.string() });",
      "z.object({ name: z.string().trim() });",
    ],
  },
  "no-dynamic-replacement": {
    at: server,
    bad: ['body.replaceAll("<dir>", skill.directory);'],
    good: [
      'body.replaceAll("<dir>", () => skill.directory);',
      'body.replace(/a/g, "b");',
    ],
  },
  "no-fixed-sleep": {
    at: "apps/server/src/x.test.ts",
    bad: [
      "await Bun.sleep(50);",
      "await new Promise((r) => setTimeout(r, 50));",
    ],
    good: ["await waitFor(() => done);", "await Bun.sleep(0);"],
  },
  "no-inherited-env": {
    at: server,
    bad: [
      "spawn(cmd, { env: process.env, signal });",
      "const env = { ...process.env, A: 1 };",
    ],
    good: ["spawn(cmd, { env: { PATH: process.env.PATH }, signal });"],
  },
  "no-internal-anchor": {
    at: web,
    bad: ['const a = <a href="/system">x</a>;'],
    good: [
      'const a = <Link to="/system">x</Link>;',
      'const a = <a href="https://x.y">x</a>;',
    ],
  },
  "no-node-in-web": {
    at: web,
    bad: [
      'import { a } from "@nakama/core";',
      'import { join } from "node:path";',
    ],
    good: [
      'import type { A } from "@nakama/core";',
      'import { a } from "@nakama/core/a";',
    ],
  },
  "no-quadratic-regex": {
    at: server,
    bad: [String.raw`const r = /<!--[\s\S]*?-->/g;`, "const r = /(a+b)+/;"],
    good: ["const r = /^[a-z]+$/;"],
  },
  "no-raw-error-response": {
    at: server,
    bad: ["errorResponse(error.message, 500);"],
    good: [
      "errorResponse(formatServerError(error), 500);",
      "if (error instanceof NakamaApiError) { errorResponse(error.message, error.status); }",
    ],
  },
  "no-secure-context-api": {
    at: web,
    bad: ["const id = crypto.randomUUID();"],
    good: ["const id = createClientId();"],
  },
  "no-silent-catch": {
    at: server,
    bad: ["save().catch(() => null);", "try { save(); } catch {}"],
    good: [
      "save().catch((error) => log(error));",
      "save().catch(() => { /* The file may be gone already. */ });",
    ],
  },
  "no-split-chunk-decode": {
    at: server,
    bad: [
      'out.on("data", (chunk) => { text += chunk.toString(); });',
      'out.on("data", (chunk) => { text += String(chunk); });',
    ],
    good: [
      'out.setEncoding("utf8").on("data", (chunk) => { text += chunk; });',
    ],
  },
  "no-uncontrolled-value": {
    at: web,
    bad: ["const x = <Select value={selectedId ?? undefined} />;"],
    good: ["const x = <Select value={selectedId} />;"],
  },
  "no-undefined-env": {
    at: "apps/server/src/x.test.ts",
    bad: ["process.env.PATH = originalPath;"],
    good: ["if (originalPath) { process.env.PATH = originalPath; }"],
  },
  "pale-text-needs-dark": {
    at: web,
    bad: ['const a = <p className="text-emerald-200 text-xs" />;'],
    good: [
      'const a = <p className="text-emerald-700 text-xs dark:text-emerald-200" />;',
    ],
  },
  "required-org-id": {
    at: db,
    bad: ["function f(orgId?: string) {}", 'const o = session.orgId ?? "";'],
    good: ["function f(orgId: string) {}"],
  },
  "scoped-lookup": {
    at: server,
    bad: ["await db.getMcpServerByName(name);"],
    good: ["await db.getMcpServerByName(orgId, name);"],
  },
  "select-value-label": {
    at: web,
    bad: ['const a = <SelectValue placeholder="Agent" />;'],
    good: ["const a = <SelectValue>{label}</SelectValue>;"],
  },
  "spawn-needs-deadline": {
    at: server,
    bad: ["function f() { spawn(cmd, args); }"],
    good: ["function f() { spawn(cmd, args, { signal }); }"],
  },
  "stat-ino-bigint": {
    at: server,
    bad: ["function f() { const { ino } = statSync(path); return ino; }"],
    good: [
      "function f() { const { ino } = statSync(path, { bigint: true }); return ino; }",
      "function f() { return statSync(path).size; }",
    ],
  },
  "unique-temp-path": {
    at: server,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: linted source text
    bad: ["const temp = `${path}.tmp`;"],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: linted source text
    good: ["const temp = `${path}.${randomUUID()}.tmp`;"],
  },
};

test("each rule finds the past bug and accepts its fix", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nakama-guardrails-"));

  try {
    await cp(import.meta.dirname, join(dir, "tools/oxlint/guardrails"), {
      recursive: true,
    });
    await symlink(
      join(ROOT, "node_modules"),
      join(dir, "node_modules"),
      "junction"
    );
    await Bun.write(
      join(dir, ".oxlintrc.json"),
      JSON.stringify({
        categories: { correctness: "off" },
        jsPlugins: [
          {
            name: "guardrails",
            specifier: "./tools/oxlint/guardrails/index.ts",
          },
        ],
        rules: Object.fromEntries(
          Object.keys(rules).map((rule) => [`guardrails/${rule}`, "error"])
        ),
      })
    );

    const expected: string[] = [];

    for (const [rule, { at, bad, good }] of Object.entries(samples)) {
      for (const [kind, codes] of Object.entries({ bad, good })) {
        for (const [index, code] of codes.entries()) {
          const id = `${rule}-${kind}-${index}`;
          const file = join(dir, at.replace("/x.", `/${id}.`));

          await mkdir(dirname(file), { recursive: true });
          await Bun.write(file, code);

          if (kind === "bad") {
            expected.push(`${id} ${rule}`);
          }
        }
      }
    }

    const { stdout } = Bun.spawnSync(
      [
        canaryBin(),
        "lint",
        "--no-script",
        "-f",
        "unix",
        "--all",
        "apps",
        "packages",
      ],
      { cwd: dir, stderr: "pipe" }
    );

    const found = Array.from(
      stdout
        .toString()
        .matchAll(/[\\/]([\w-]+-\d+)\.\S*:\d+:\d+: .*guardrails\(([\w-]+)\)/g),
      ([, id, rule]) => `${id} ${rule}`
    ).filter((line) => {
      const [id, rule] = line.split(" ");

      return id?.startsWith(`${rule}-bad`) || id?.startsWith(`${rule}-good`);
    });

    expect([...new Set(found)].sort()).toEqual(expected.sort());
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}, 30_000);
