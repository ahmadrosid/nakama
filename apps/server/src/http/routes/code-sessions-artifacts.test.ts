import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { getProfileArtifactsDir } from "@nakama/core";
import { setupTestConfigDir } from "../../test-config-dir";
import {
  createScenario,
  ORG_ID,
  tempRepo,
  useCodeModeTestEnv,
} from "./code-session-test-helpers";

setupTestConfigDir("nakama-code-session-artifacts-test-");

useCodeModeTestEnv();

async function codeChat() {
  const scenario = await createScenario();
  const folder = tempRepo();
  await scenario.addProject(folder);
  const sessionId = await scenario.createCodeSession(folder);

  const read = (artifactPath: string, method = "GET") =>
    scenario.call(
      `/v1/code/sessions/${sessionId}/artifacts/content?inline=1&path=${encodeURIComponent(artifactPath)}`,
      method
    );

  return { ...scenario, folder, read, sessionId };
}

describe("code chat artifacts", () => {
  test("serve an artifact from the project's artifacts folder", async () => {
    const { folder, read } = await codeChat();
    mkdirSync(path.join(folder, "artifacts"));
    writeFileSync(path.join(folder, "artifacts", "page.html"), "<p>hi</p>");

    const response = await read("page.html");

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("text/html");
    expect(await response.text()).toBe("<p>hi</p>");
    expect((await read("page.html", "HEAD")).status).toBe(200);
  });

  test("serve an artifact the profile saved when the project has none", async () => {
    const { read } = await codeChat();
    const profileDir = getProfileArtifactsDir(ORG_ID, "profile_owner");
    mkdirSync(profileDir, { recursive: true });
    writeFileSync(path.join(profileDir, "notes.md"), "# notes");

    const response = await read("notes.md");

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("# notes");
  });

  test("refuse a path outside the artifacts folder", async () => {
    const { folder, read } = await codeChat();
    mkdirSync(path.join(folder, "artifacts"));
    writeFileSync(path.join(folder, "secret.txt"), "secret");

    expect((await read("../secret.txt")).status).toBe(404);
    expect((await read(path.join(folder, "secret.txt"))).status).toBe(404);
  });

  test("answer 404 for a missing artifact and an unknown chat", async () => {
    const { call, read } = await codeChat();

    expect((await read("missing.html")).status).toBe(404);
    expect(
      (await call("/v1/code/sessions/nope/artifacts/content?path=page.html"))
        .status
    ).toBe(404);
  });
});
