import { describe, expect, test } from "bun:test";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import type * as acp from "@agentclientprotocol/sdk";
import { isEditInsideFolder } from "./acp-edit-policy";

const folder = realpathSync(mkdtempSync(path.join(os.tmpdir(), "acp-folder-")));

const outside = mkdtempSync(path.join(os.tmpdir(), "acp-outside-"));

mkdirSync(path.join(folder, "notes"));

writeFileSync(path.join(folder, "notes", "a.md"), "x");

function edit(
  paths: string[],
  kind: acp.ToolKind = "edit"
): acp.ToolCallUpdate {
  return {
    kind,
    locations: paths.map((p) => ({ path: p })),
    toolCallId: "t",
  };
}

describe("ACP edit policy", () => {
  test("approves an edit to an existing file inside the folder", () => {
    expect(
      isEditInsideFolder(folder, edit([path.join(folder, "notes", "a.md")]))
    ).toBe(true);
  });

  test("approves creating a new file inside the folder", () => {
    expect(
      isEditInsideFolder(folder, edit([path.join(folder, "new.md")]))
    ).toBe(true);
  });

  test("denies missing, non-directory and redirected roots", () => {
    const link = path.join(folder, "redirected");
    symlinkSync(outside, link, "junction");

    for (const root of [
      link,
      path.join(folder, "missing"),
      path.join(folder, "notes", "a.md"),
    ]) {
      expect(isEditInsideFolder(root, edit([path.join(root, "x.md")]))).toBe(
        false
      );
    }
  });

  test("denies an edit outside the folder", () => {
    expect(isEditInsideFolder(folder, edit([path.join(outside, "x.md")]))).toBe(
      false
    );
  });

  test("keeps the first character of a missing directory under the drive root", () => {
    const root = path.parse(folder).root;
    const lookalike = path.join(root, "X" + folder.slice(root.length), "x.md");

    expect(isEditInsideFolder(folder, edit([lookalike]))).toBe(false);
  });

  test("denies a path that escapes with ..", () => {
    expect(
      isEditInsideFolder(folder, edit([path.join(folder, "..", "x.md")]))
    ).toBe(false);
  });

  test("denies a symlink that points outside the folder", () => {
    const link = path.join(folder, "link");
    symlinkSync(outside, link);
    expect(isEditInsideFolder(folder, edit([path.join(link, "x.md")]))).toBe(
      false
    );
  });

  test("denies a command, a delete, and an edit with no paths", () => {
    expect(
      isEditInsideFolder(folder, edit([path.join(folder, "a")], "execute"))
    ).toBe(false);
    expect(
      isEditInsideFolder(folder, edit([path.join(folder, "a")], "delete"))
    ).toBe(false);
    expect(isEditInsideFolder(folder, edit([]))).toBe(false);
  });

  test("denies .. after a link, which the system resolves outside the folder", () => {
    mkdirSync(path.join(outside, "deep"), { recursive: true });
    symlinkSync(path.join(outside, "deep"), path.join(folder, "deep-link"));

    // The folder reads deep-link/../x.md as the folder's x.md; the system
    // follows the link first and writes outside.
    expect(
      isEditInsideFolder(folder, edit([`${folder}/deep-link/../x.md`]))
    ).toBe(false);
  });

  test("denies a path through a link that points nowhere", () => {
    symlinkSync(path.join(outside, "missing"), path.join(folder, "dangling"));

    expect(
      isEditInsideFolder(folder, edit([path.join(folder, "dangling", "x.md")]))
    ).toBe(false);
  });

  test("approves a new file in a new folder inside the folder", () => {
    expect(
      isEditInsideFolder(folder, edit([path.join(folder, "new-dir", "x.md")]))
    ).toBe(true);
  });

  test("denies a file with a second name, which an edit would change too", () => {
    const shared = path.join(outside, "shared.md");
    writeFileSync(shared, "x");
    linkSync(shared, path.join(folder, "shared.md"));

    expect(
      isEditInsideFolder(folder, edit([path.join(folder, "shared.md")]))
    ).toBe(false);
  });

  test("denies a relative path", () => {
    expect(isEditInsideFolder(folder, edit(["a.md"]))).toBe(false);
  });
});
