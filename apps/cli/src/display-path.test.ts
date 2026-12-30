import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import { formatCliDisplayPath } from "./display-path";

describe("formatCliDisplayPath", () => {
  const home = homedir();

  const soulDir = join(
    home,
    ".nakama",
    "orgs",
    "org_052abc599f8446afb7fde999214c776c",
    "profiles",
    "linus-torvalds"
  );

  test("masks home, org id, and profile id by default", () => {
    expect(formatCliDisplayPath(soulDir)).toBe(
      "~/.nakama/orgs/<org>/profiles/<profile>"
    );
  });

  test("masks foreign home prefixes", () => {
    expect(
      formatCliDisplayPath("/Users/other/.nakama/orgs/org_abc/profiles/bot")
    ).toBe("~/.nakama/orgs/<org>/profiles/<profile>");
  });
});
