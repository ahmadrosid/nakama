import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import {
  argsFile,
  type CodeRequestBody,
  codeRequest,
  fakeGh,
  fakeGhWrite,
  ghArgs,
  ghArgument,
  inputFile,
  projectFolder,
  REPOSITORY,
  setupFakeGh,
} from "./github-pull-requests-test-helpers";

setupFakeGh("nakama-github-issue-actions-test-");

function act(action: CodeRequestBody, member = false) {
  return codeRequest("issues/7/actions", {
    body: { path: projectFolder(), repository: REPOSITORY, ...action },
    member,
  });
}

function create(overrides: CodeRequestBody = {}) {
  return codeRequest("issues", {
    body: {
      assignees: [],
      body: "",
      labels: [],
      path: projectFolder(),
      repository: REPOSITORY,
      title: "New issue",
      ...overrides,
    },
  });
}

describe.skipIf(process.platform === "win32")("issue actions", () => {
  const ISSUE = "repos/acme/billing-api/issues/7";

  test.each([
    [
      { action: "close", reason: "completed" },
      "PATCH",
      ISSUE,
      { state: "closed", state_reason: "completed" },
    ],
    [
      { action: "close", reason: "not-planned" },
      "PATCH",
      ISSUE,
      { state: "closed", state_reason: "not_planned" },
    ],
    [{ action: "reopen" }, "PATCH", ISSUE, { state: "open" }],
    [
      { action: "comment", body: "@file" },
      "POST",
      `${ISSUE}/comments`,
      { body: "@file" },
    ],
    [{ action: "edit", title: "New" }, "PATCH", ISSUE, { title: "New" }],
    [
      { action: "edit", body: "", title: "New" },
      "PATCH",
      ISSUE,
      { body: "", title: "New" },
    ],
    [
      { action: "toggle", field: "label", name: "bug", on: true },
      "POST",
      `${ISSUE}/labels`,
      { labels: ["bug"] },
    ],
    [
      { action: "toggle", field: "assignee", name: "dana", on: false },
      "DELETE",
      `${ISSUE}/assignees`,
      { assignees: ["dana"] },
    ],
  ])("sends %j to GitHub", async (action, method, endpoint, input) => {
    fakeGhWrite();

    const response = await act(action);

    expect(response.status).toBe(204);
    expect(ghArgs().slice(0, 4)).toEqual(["api", "--method", method, endpoint]);
    expect(JSON.parse(readFileSync(inputFile(), "utf8"))).toEqual(input);
  });

  test("closes an issue as a duplicate of another issue", async () => {
    fakeGh(
      `case "$*" in *closeIssue*) ;; *) printf '%s' '{"data":{"repository":{"issue":{"id":"I_7"},"original":{"id":"I_5"}}}}';; esac`
    );

    const response = await act({
      action: "close",
      duplicateOf: 5,
      reason: "duplicate",
    });

    expect(response.status).toBe(204);
    expect(ghArgument("issue")).toBe("I_7");
    expect(ghArgument("original")).toBe("I_5");
  });

  test("does not close an issue when the original does not exist", async () => {
    fakeGh(
      `printf '%s' '{"data":{"repository":{"issue":{"id":"I_7"},"original":null}},"errors":[{"type":"NOT_FOUND","path":["repository","original"]}]}'\nexit 1`
    );

    const response = await act({
      action: "close",
      duplicateOf: 5,
      reason: "duplicate",
    });

    expect(response.status).toBe(404);
    expect(ghArgument("original")).toBe("5");
  });

  test("removes a label by its encoded name", async () => {
    fakeGhWrite();

    const response = await act({
      action: "toggle",
      field: "label",
      name: "a/../b",
      on: false,
    });

    expect(response.status).toBe(204);
    expect(ghArgs()).toContain(`${ISSUE}/labels/a%2F..%2Fb`);
  });

  test.each([
    [{ action: "comment", body: "  " }],
    [{ action: "edit" }],
    [{ action: "close", reason: "duplicate" }],
    [{ action: "close", duplicateOf: 7, reason: "duplicate" }],
    [{ action: "toggle", field: "assignee", name: "a/b", on: true }],
    [{ action: "delete" }],
  ])("refuses %j before it runs gh", async (action) => {
    fakeGhWrite();

    const response = await act(action);

    expect(response.status).toBe(400);
    expect(existsSync(argsFile())).toBe(false);
  });

  test("refuses a member who is not an organization admin", async () => {
    fakeGhWrite();

    const response = await act({ action: "reopen" }, true);

    expect(response.status).toBe(403);
    expect(existsSync(argsFile())).toBe(false);
  });

  test("refuses when the project now has another repository", async () => {
    fakeGhWrite();

    const response = await act({ action: "reopen", repository: "acme/other" });

    expect(response.status).toBe(409);
    expect(existsSync(argsFile())).toBe(false);
  });

  test("is not served outside the desktop app", async () => {
    delete process.env.NAKAMA_DESKTOP;
    fakeGhWrite();

    const response = await act({ action: "reopen" });

    expect(response.status).toBe(404);
    expect(existsSync(argsFile())).toBe(false);
  });

  test.each([
    [403, 403],
    [404, 404],
    [410, 409],
    [500, 502],
  ])("turns GitHub status %d into %d with no GitHub text", async (from, to) => {
    fakeGhWrite(
      `echo '{"message":"secret detail","status":"${from}"}'\nexit 1`
    );

    const response = await act({ action: "reopen" });

    expect(response.status).toBe(to);
    expect(await response.text()).not.toContain("secret detail");
  });
});

describe.skipIf(process.platform === "win32")("issue create route", () => {
  test("creates the issue and returns its number and URL", async () => {
    fakeGhWrite(
      `printf '%s' '{"html_url":"https://github.com/acme/billing-api/issues/8","number":8}'`
    );

    const response = await create({
      assignees: ["dana"],
      body: "Steps to reproduce",
      labels: ["bug"],
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      number: 8,
      url: "https://github.com/acme/billing-api/issues/8",
    });
    expect(ghArgs().slice(0, 4)).toEqual([
      "api",
      "--method",
      "POST",
      "repos/acme/billing-api/issues",
    ]);
    expect(JSON.parse(readFileSync(inputFile(), "utf8"))).toEqual({
      assignees: ["dana"],
      body: "Steps to reproduce",
      labels: ["bug"],
      title: "New issue",
    });
  });

  test.each([
    [{ title: "" }],
    [{ title: "  " }],
    [{ title: "x".repeat(257) }],
    [{ assignees: ["a/b"] }],
  ])("refuses %j before it runs gh", async (overrides) => {
    fakeGhWrite();

    const response = await create(overrides);

    expect(response.status).toBe(400);
    expect(existsSync(argsFile())).toBe(false);
  });

  test("refuses when the project now has another repository", async () => {
    fakeGhWrite();

    const response = await create({ repository: "acme/other" });

    expect(response.status).toBe(409);
    expect(existsSync(argsFile())).toBe(false);
  });

  test("refuses when issues are turned off on the repository", async () => {
    fakeGhWrite(
      `printf '%s' '{"message":"Issues are disabled for this repo in the API","status":"410"}'\nexit 1`
    );

    const response = await create();

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: "Issues are turned off for this repository.",
    });
  });
});
