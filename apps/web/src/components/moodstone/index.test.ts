import { describe, expect, test } from "bun:test";
import { moodstoneIndexes, moodstoneSvg } from "./index";

describe("moodstoneIndexes", () => {
  test("keeps the shipped identity hash stable", () => {
    // Existing profiles must keep the same face and color across releases.
    expect(moodstoneIndexes("profile-123")).toEqual({
      avatarIndex: 6,
      colorIndex: 0,
    });
    expect(moodstoneIndexes("agent-alpha")).toEqual({
      avatarIndex: 3,
      colorIndex: 1,
    });
  });
});

describe("moodstoneSvg", () => {
  test("an animated face loops and carries the upstream MIT notice", () => {
    const svg = moodstoneSvg(0, 0, true, "thinking");

    expect(svg).toContain("<animate");
    expect(svg).toMatch(/^<svg[^>]*><!--[\s\S]*?-->/);
    expect(svg).not.toContain("MOODSTONE_");
  });

  test("a still face is one frame", () => {
    const svg = moodstoneSvg(0, 0, false, "idle");

    expect(svg).not.toContain("<animate");
  });
});
