import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { NakamaApiError } from "@nakama/core/api-error";
import { createClientErrorReporter } from "./client-errors";

const savedWindow = globalThis.window;

beforeEach(() => {
  Object.assign(globalThis, { window: { nakamaDesktop: {} } });
});

afterEach(() => {
  globalThis.window = savedWindow;
});

test("one crash is sent once", () => {
  const send = mock(async () => {});
  const report = createClientErrorReporter(send);
  const error = new TypeError("x is undefined");

  report(error);
  report(error);

  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith({
    message: "x is undefined",
    name: "TypeError",
    stack: error.stack,
  });
});

test.each([
  new NakamaApiError("Not allowed", 403),
  new DOMException("Stopped", "AbortError"),
  new TypeError("Failed to fetch"),
  "text",
])("an expected failure is not a crash %#", (error) => {
  const send = mock(async () => {});

  createClientErrorReporter(send)(error);

  expect(send).not.toHaveBeenCalled();
});

test("a browser sends nothing", () => {
  window.nakamaDesktop = undefined;
  const send = mock(async () => {});

  createClientErrorReporter(send)(new Error("crash"));

  expect(send).not.toHaveBeenCalled();
});

test("a crash loop stops after five reports", () => {
  const send = mock(async () => {});
  const report = createClientErrorReporter(send);

  for (let index = 0; index < 20; index += 1) {
    report(new Error(`crash ${index}`));
  }

  expect(send).toHaveBeenCalledTimes(5);
});
