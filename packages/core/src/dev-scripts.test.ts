import { expect, test } from "bun:test";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dir, "..", "..", "..");

// `bun run --filter` ignores Ctrl+C on Windows, so the server and Vite keep
// running after the prompt returns: https://github.com/oven-sh/bun/issues/42962
test("dev scripts can be stopped with Ctrl+C on Windows", async () => {
  const { scripts }: { scripts: Record<string, string> } = await Bun.file(
    join(REPO_ROOT, "package.json")
  ).json();

  const filtered = Object.keys(scripts).filter(
    (name) => /^dev(:|$)/.test(name) && scripts[name]?.includes("--filter")
  );

  expect(filtered).toEqual([]);
});
