import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  argsFile,
  codeRequest,
  compare,
  fakeCompare,
  fork,
  ghFile,
  homeFolder,
  jq,
  projectFolder,
  REPOSITORY,
  saveProject,
  setupFakeGh,
} from "./github-pull-requests-test-helpers";

const realGit = Bun.which("git");

setupFakeGh("nakama-pr-compare-");

describe.skipIf(process.platform === "win32" || !jq)(
  "pull request compare",
  () => {
    const commit = {
      commit: {
        author: { date: "2026-07-01", name: "Ana" },
        message: "Title\n\nBody",
      },
      sha: "a".repeat(40),
    };

    function comparison(
      total: number,
      files: unknown[] = [],
      pulls?: unknown[],
      canonical = REPOSITORY,
      message = commit.commit.message
    ) {
      const file = `${argsFile()}.json`;
      writeFileSync(
        file,
        JSON.stringify({
          ahead_by: total,
          commits: total
            ? Array.from({ length: Math.min(100, total) }, () => ({
                ...commit,
                commit: { ...commit.commit, message },
              }))
            : [],
          files,
          permalink_url: "https://github.com/a/b/compare/a:111...a:222",
          total_commits: total,
        })
      );
      fakeCompare(
        `"${jq}" -r "$4" '${file}' | /usr/bin/tee '${argsFile()}.bytes'`,
        pulls,
        canonical
      );
    }

    test.each(["clone", "fork"] as const)(
      "compares a normal %s with exactly two GitHub calls",
      async (project) => {
        if (project === "fork") {
          fork();
        }

        comparison(1);
        const response = await compare("repo-cleanup/#100%", "release/v1");
        const baseRepo = project === "clone" ? REPOSITORY : "upstream/app";

        const calls = readFileSync(`${argsFile()}.calls`, "utf8")
          .trim()
          .split("\n")
          .sort();

        expect(response.status).toBe(200);
        expect(calls).toEqual([
          `repos/${baseRepo}/compare/release%2Fv1...acme%3Abilling-api%3Arepo-cleanup%2F%23100%25?per_page=100`,
          `repos/${baseRepo}/pulls?base=release%2Fv1&head=acme%3Arepo-cleanup%2F%23100%25&state=open`,
        ]);
      }
    );

    test("finds the exact open pull request after a rename without repeating a successful comparison", async () => {
      fork();
      comparison(
        1,
        [],
        [
          {
            head: { repo: { full_name: "acme/other" } },
            number: 22,
            title: "Other PR",
          },
          {
            body: "First line\r\nSecond line",
            head: { repo: { full_name: "Acme/Billing-Renamed" } },
            number: 41,
            title: "Existing PR",
          },
        ],
        "Acme/Billing-Renamed"
      );
      const response = await compare("repo-cleanup/#100%", "release/v1");
      expect(response.status).toBe(200);
      const reply = await response.json();

      expect(reply).toMatchObject({
        commitCount: 1,
        commits: [{ author: "Ana", title: "Title" }],
        version: "https://github.com/a/b/compare/a:111...a:222",
        existing: {
          body: "First line\r\nSecond line",
          number: 41,
          title: "Existing PR",
        },
      });
      expect(readFileSync(`${argsFile()}.compare`, "utf8")).toBe(
        "repos/upstream/app/compare/release%2Fv1...acme%3Abilling-api%3Arepo-cleanup%2F%23100%25?per_page=100"
      );
      expect(readFileSync(`${argsFile()}.pulls`, "utf8")).toBe(
        "repos/upstream/app/pulls?base=release%2Fv1&head=acme%3Arepo-cleanup%2F%23100%25&state=open"
      );

      const calls = readFileSync(`${argsFile()}.calls`, "utf8")
        .trim()
        .split("\n");

      expect(calls).toHaveLength(4);
      expect(calls.filter((call) => call.includes("/compare/"))).toHaveLength(
        1
      );
      expect(calls.filter((call) => call.includes("/pulls?"))).toHaveLength(2);
    });

    test("repeats the compare and the open pull request read with the new owner after a transfer", async () => {
      fork();
      comparison(
        1,
        [],
        [
          {
            head: { repo: { full_name: "new-owner/billing-api" } },
            number: 59,
            title: "Moved PR",
          },
        ],
        "new-owner/billing-api"
      );
      const response = await compare();

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        commitCount: 1,
        existing: { number: 59 },
      });
      expect(readFileSync(`${argsFile()}.compare`, "utf8")).toBe(
        "repos/upstream/app/compare/main...new-owner%3Abilling-api%3Atopic?per_page=100"
      );
      expect(readFileSync(`${argsFile()}.pulls`, "utf8")).toBe(
        "repos/upstream/app/pulls?base=main&head=new-owner%3Atopic&state=open"
      );
      expect(
        readFileSync(`${argsFile()}.calls`, "utf8").trim().split("\n")
      ).toHaveLength(5);
    });

    test("returns an empty comparison and classifies missing branches and unrelated history", async () => {
      comparison(0);
      expect(await (await compare()).json()).toMatchObject({
        commitCount: 0,
        files: [],
        status: "ready",
      });
      fakeCompare(
        'printf \'%s\' \'{"status":"404","message":"No common ancestor between main and topic"}\'; exit 1'
      );
      expect(await (await compare()).json()).toMatchObject({
        status: "no-common-history",
      });
    });

    test.each(["base", "head"] as const)(
      "identifies the missing %s branch",
      async (side) => {
        fakeCompare(
          "printf '%s' '{\"status\":\"404\"}'; exit 1",
          [],
          REPOSITORY,
          side
        );

        expect(await (await compare()).json()).toMatchObject({
          missingBranch: side,
          status: "not-found",
        });
      }
    );

    test("accepts an empty commit message and has no login for a Git author", async () => {
      comparison(1, [], [], REPOSITORY, "");

      const response = await compare();
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        commits: [{ author: "Ana", login: null, title: "" }],
      });
    });

    test("caps the escaped JSON at 300 files and marks missing patches", async () => {
      comparison(
        120,
        Array.from({ length: 300 }, (_, index) => ({
          additions: 1,
          deletions: 0,
          filename: `file-${index}-${"字".repeat(100)}`,
          patch: index === 1 ? undefined : '\u0000😃\n"'.repeat(8000),
          status: "modified",
        }))
      );

      const response = await compare();
      expect(response.status).toBe(200);
      const reply = await response.json();
      expect(reply.commits).toHaveLength(100);
      expect(reply.commitCount).toBe(120);
      expect(reply.files).toHaveLength(300);
      expect(reply.filesMissing).toBe(true);
      expect(Array.from(reply.files[0].patch)).toHaveLength(12_000);
      expect(reply.files[0].cut).toBe(true);
      expect(reply.files[1]).toMatchObject({ cut: true, patch: null });
      expect(reply.files.at(-1)).toMatchObject({ cut: true, patch: null });
      expect(readFileSync(`${argsFile()}.bytes`).byteLength).toBeLessThan(
        2 * 1024 * 1024
      );

      const patchBytes = reply.files.reduce(
        (bytes: number, file: { patch: string | null }) =>
          bytes +
          (file.patch === null
            ? 0
            : Buffer.byteLength(JSON.stringify(file.patch))),
        0
      );

      expect(patchBytes).toBeLessThanOrEqual(1024 * 1024);
    });

    test("caps the complete compare JSON even when file paths use the budget", async () => {
      comparison(
        1,
        Array.from({ length: 300 }, (_, index) => ({
          additions: 1,
          deletions: 1,
          filename: `path-${index}-${"字".repeat(2000)}`,
          previous_filename: `old-${index}-${"字".repeat(2000)}`,
          status: "renamed",
        })),
        [
          {
            body: "\u0000".repeat(65_536),
            head: { repo: { full_name: REPOSITORY } },
            number: 41,
            title: "Existing PR",
          },
        ]
      );
      const response = await compare();

      expect(response.status).toBe(200);
      const bytes = await response.arrayBuffer();
      const reply = JSON.parse(new TextDecoder().decode(bytes));

      expect(bytes.byteLength).toBeLessThan(2 * 1024 * 1024);
      expect(reply.existing).toMatchObject({ body: null, number: 41 });
      expect(reply.filesMissing).toBe(true);
      expect(reply.files.length).toBeLessThan(300);
      expect(reply.files.length).toBeGreaterThan(0);
      expect(readFileSync(`${argsFile()}.bytes`).byteLength).toBeLessThan(
        2 * 1024 * 1024
      );
    });

    test.each([
      { body: null, expected: "", kind: "an empty" },
      { body: "x".repeat(131_073), expected: null, kind: "no oversized" },
    ])("returns $kind existing body", async ({ body, expected }) => {
      comparison(
        1,
        [],
        [
          {
            body,
            head: { repo: { full_name: REPOSITORY } },
            number: 41,
            title: "Existing PR",
          },
        ]
      );

      const response = await compare();

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        existing: { body: expected, number: 41 },
      });
    });

    test("reports conflicts without a write to the project", async () => {
      if (!realGit) {
        throw new Error("git is required");
      }

      const git = (folder: string, ...args: string[]) => {
        const result = Bun.spawnSync(
          [
            realGit,
            "-c",
            "user.name=Ana",
            "-c",
            "user.email=ana@example.com",
            "-c",
            "commit.gpgsign=false",
            ...args,
          ],
          { cwd: folder, env: { HOME: homeFolder() } }
        );

        expect(result.stderr.toString()).not.toContain("fatal");
        expect(result.exitCode).toBe(0);
      };

      const remote = path.join(homeFolder(), "remotes", `${REPOSITORY}.git`);
      mkdirSync(remote, { recursive: true });
      git(remote, "init", "--quiet", "--initial-branch=main");

      const commit = (text: string, file = "a.txt") => {
        writeFileSync(path.join(remote, file), text);
        git(remote, "add", ".");
        git(remote, "commit", "--quiet", "-m", text);
      };

      commit("start");
      git(remote, "branch", "clean");
      git(remote, "switch", "--quiet", "-c", "topic/#1");
      commit("topic");
      git(remote, "switch", "--quiet", "clean");
      commit("other", "b.txt");
      git(remote, "switch", "--quiet", "main");
      commit("main");

      git(projectFolder(), "init", "--quiet");
      saveProject(`https://github.com/${REPOSITORY}.git`);

      const wrapper = path.join(path.dirname(ghFile()), "git");
      writeFileSync(wrapper, `#!/bin/sh\nexec '${realGit}' "$@"\n`);
      chmodSync(wrapper, 0o755);
      writeFileSync(
        path.join(homeFolder(), ".gitconfig"),
        `[url "file://${path.join(homeFolder(), "remotes")}/"]\n\tinsteadOf = https://github.com/\n`
      );

      const conflicts = (head: string) =>
        codeRequest(
          `pull-request-conflicts?${new URLSearchParams({ base: "main", head, path: projectFolder() })}`
        );

      const files = () =>
        readdirSync(path.join(projectFolder(), ".git"), { recursive: true })
          .map(String)
          .sort();

      const before = files();

      expect(await (await conflicts("topic/#1")).json()).toEqual({
        conflicts: true,
      });
      expect(await (await conflicts("clean")).json()).toEqual({
        conflicts: false,
      });
      expect((await conflicts("missing")).status).toBe(409);
      expect(files()).toEqual(before);

      git(
        projectFolder(),
        "fetch",
        "--quiet",
        "--depth=1",
        `file://${remote}`,
        "main"
      );
      expect(await (await conflicts("clean")).json()).toEqual({
        conflicts: false,
      });

      rmSync(path.join(projectFolder(), ".git"), { recursive: true });
      git(remote, "config", "uploadpack.allowFilter", "true");
      git(
        homeFolder(),
        "clone",
        "--quiet",
        "--filter=blob:none",
        "--no-checkout",
        `file://${remote}`,
        "partial"
      );
      renameSync(
        path.join(homeFolder(), "partial", ".git"),
        path.join(projectFolder(), ".git")
      );
      git(
        projectFolder(),
        "remote",
        "set-url",
        "origin",
        `https://github.com/${REPOSITORY}.git`
      );

      expect(await (await conflicts("topic/#1")).json()).toEqual({
        conflicts: true,
      });
      expect(await (await conflicts("clean")).json()).toEqual({
        conflicts: false,
      });

      git(projectFolder(), "fetch", "--quiet", "--depth=1", "origin", "main");
      expect(await (await conflicts("topic/#1")).json()).toEqual({
        conflicts: true,
      });
    });

    test("marks an empty file and keeps the full title of a single commit", async () => {
      comparison(
        1,
        [
          {
            additions: 0,
            deletions: 0,
            filename: ".gitkeep",
            sha: "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391",
            status: "added",
          },
        ],
        [],
        REPOSITORY,
        "x".repeat(400)
      );

      const reply = await (await compare()).json();
      expect(reply.files[0].empty).toBe(true);
      expect(reply.commits[0].title).toHaveLength(400);
    });
  }
);
