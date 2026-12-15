import { expect, test } from "bun:test";
import { appShellMainClassName } from "@/components/Layout";

test("a chat reserves no scrollbar gutter, so its header rule reaches the right edge", () => {
  expect(appShellMainClassName("chat", "/chat/p1/s1")).not.toContain(
    "scrollbar-gutter"
  );
});

test("a page that scrolls in the main area keeps its scrollbar gutter", () => {
  expect(appShellMainClassName("customize", "/settings")).toContain(
    "scrollbar-gutter:stable"
  );
});
