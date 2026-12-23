import { describe, expect, test } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getCliConfigPath,
  loadSavedCliOrgId,
  loadSavedCliProfileId,
  loadSavedCliServerUrl,
  resolveCliWorkFolder,
  saveCliOrgId,
  saveCliProfileId,
  saveCliServerUrl,
  setCliConfigScope,
} from "./cli-config";

async function withCliConfigDir<T>(run: () => Promise<T>): Promise<T> {
  const configDir = await mkdtemp(join(tmpdir(), "nakama-cli-"));
  const previous = process.env.NAKAMA_CONFIG_DIR;
  process.env.NAKAMA_CONFIG_DIR = configDir;

  try {
    return await run();
  } finally {
    if (previous === undefined) {
      delete process.env.NAKAMA_CONFIG_DIR;
    } else {
      process.env.NAKAMA_CONFIG_DIR = previous;
    }
  }
}

describe("cli-config", () => {
  test("isolates remote preferences by server and user without storing identity", async () => {
    await withCliConfigDir(async () => {
      try {
        await saveCliProfileId("local");
        setCliConfigScope("https://one.example", "user1");
        expect(await loadSavedCliProfileId()).toBeNull();
        await saveCliProfileId("remote");
        const path = getCliConfigPath();
        expect(await readFile(path, "utf8")).toBe(
          "# Nakama CLI\nprofile_id=remote\n"
        );
        setCliConfigScope("https://two.example", "user1");
        expect(await loadSavedCliProfileId()).toBeNull();
        setCliConfigScope("https://one.example", "user2");
        expect(await loadSavedCliProfileId()).toBeNull();
        setCliConfigScope("https://one.example", "user1");
        expect(await loadSavedCliProfileId()).toBe("remote");
      } finally {
        setCliConfigScope();
      }

      expect(await loadSavedCliProfileId()).toBe("local");
    });
  });

  test("ignores unknown keys when loading cli.ini", async () => {
    await withCliConfigDir(async () => {
      const path = getCliConfigPath();
      await writeFile(
        path,
        [
          "# Nakama CLI",
          "profile_id=super_nakama",
          "evil=injected",
          "org_id=org_123",
          "another=payload",
          "",
        ].join("\n"),
        { mode: 0o600 }
      );

      expect(await loadSavedCliProfileId()).toBe("super_nakama");
      expect(await loadSavedCliOrgId()).toBe("org_123");

      await saveCliOrgId("org_123");
      await saveCliServerUrl(" https://example.com ");
      expect(await loadSavedCliServerUrl()).toBe("https://example.com");
      const raw = await readFile(path, "utf8");
      expect(raw).toContain("profile_id=super_nakama");
      expect(raw).toContain("org_id=org_123");
      expect(raw).not.toContain("evil");
      expect(raw).not.toContain("another");
      expect(raw).not.toContain("injected");
      expect(raw).not.toContain("payload");
    });
  });

  test("asks once per folder: a yes covers its subfolders, a no or a pipe keeps the profile workspace", async () => {
    await withCliConfigDir(async () => {
      const root = await realpath(
        await mkdtemp(join(tmpdir(), "nakama-cli-work-"))
      );

      const app = join(root, "app");

      // Shares the name prefix, but is not inside `app`.
      const sibling = join(root, "app2");
      await mkdir(join(app, "src"), { recursive: true });
      await mkdir(sibling);

      const asked: string[] = [];

      const answer = (yes: boolean) => async (folder: string) => {
        asked.push(folder);

        return yes;
      };

      expect(await resolveCliWorkFolder(app, null)).toBeUndefined();
      expect(await resolveCliWorkFolder(app, answer(false))).toBeUndefined();
      expect(await resolveCliWorkFolder(app, answer(true))).toBe(app);
      expect(await resolveCliWorkFolder(app, null)).toBe(app);
      expect(await resolveCliWorkFolder(join(app, "src"), answer(false))).toBe(
        join(app, "src")
      );
      expect(await resolveCliWorkFolder(sibling, null)).toBeUndefined();
      expect(
        await resolveCliWorkFolder(join(root, "gone"), answer(true))
      ).toBeUndefined();
      expect(asked).toEqual([app, app]);
    });
  });

  test("keeps the newest 100 allowed folders and allows nothing from a broken list", async () => {
    await withCliConfigDir(async () => {
      const root = await realpath(
        await mkdtemp(join(tmpdir(), "nakama-cli-cap-"))
      );

      const folders = Array.from({ length: 101 }, (_, index) =>
        join(root, `folder-${index}`)
      );

      await Promise.all(folders.map((folder) => mkdir(folder)));
      const [first, second] = folders;
      const newest = folders.at(-1) ?? root;

      // An empty entry would match every folder; it and non-text entries count for nothing.
      for (const broken of ["not json", '[""]', "[1, null]", '{"a": 1}']) {
        await writeFile(getCliConfigPath(), `trusted_folders=${broken}\n`);
        expect(await resolveCliWorkFolder(root, null)).toBeUndefined();
      }

      await writeFile(
        getCliConfigPath(),
        `profile_id=kept\ntrusted_folders=${JSON.stringify(folders.slice(0, 100))}\n`
      );

      expect(await resolveCliWorkFolder(first ?? root, null)).toBe(first);
      expect(await resolveCliWorkFolder(newest, async () => true)).toBe(newest);
      expect(await resolveCliWorkFolder(first ?? root, null)).toBeUndefined();
      expect(await resolveCliWorkFolder(second ?? root, null)).toBe(second);
      expect(await loadSavedCliProfileId()).toBe("kept");
    });
  });
});
