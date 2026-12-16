import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type * as core from "@nakama/core";
import { getProfileArtifactsDir } from "@nakama/core";
import {
  createInMemoryDatabaseAdapter,
  type DatabaseAdapter,
} from "@nakama/db";
import { AgentService } from "../services/agent-service";
import { createMinimalHonoApp } from "./test-app-helpers";
import type { TestBrowserSession } from "./test-session-helpers";

export function createApp(databaseAdapter = createInMemoryDatabaseAdapter()) {
  return createMinimalHonoApp({
    agent: new AgentService(null, null, databaseAdapter),
    databaseAdapter,
  });
}

export function saveArtifactRequest(params: {
  content: string;
  orgId: string;
  path: string;
  profileId: string;
  session: TestBrowserSession;
}): Request {
  return new Request(
    `http://localhost:4310/v1/profiles/${params.profileId}/artifacts/content?path=${encodeURIComponent(params.path)}`,
    {
      body: JSON.stringify({ content: params.content }),
      headers: params.session.headers(
        {
          "Content-Type": "application/json",
          "X-CSRF-Token": params.session.csrfToken,
        },
        params.orgId
      ),
      method: "PUT",
    }
  );
}

export async function seedProfileArtifact(params: {
  content: string;
  databaseAdapter: DatabaseAdapter;
  filename: string;
  meta?: string;
  name: string;
  orgId: string;
  profileId: string;
}): Promise<string> {
  const now = new Date().toISOString();
  await params.databaseAdapter.upsertProfile({
    createdAt: now,
    id: params.profileId,
    isSuper: false,
    model: "openrouter/auto",
    name: params.name,
    orgId: params.orgId,
    systemPrompt: "test",
    updatedAt: now,
  });

  const artifactsDir = getProfileArtifactsDir(params.orgId, params.profileId);
  await mkdir(artifactsDir, { recursive: true });
  await writeFile(join(artifactsDir, params.filename), params.content);

  if (params.meta !== undefined) {
    await writeFile(
      join(artifactsDir, `${params.filename}.nakama-meta.json`),
      params.meta
    );
  }

  return now;
}

export function publishArtifactShareRequest(params: {
  body: core.PublishArtifactShareRequest;
  host?: string;
  orgId: string;
  profileId: string;
  session: TestBrowserSession;
}): Request {
  return new Request(
    `http://${params.host ?? "localhost"}:4310/v1/profiles/${params.profileId}/artifacts/shares`,
    {
      body: JSON.stringify(params.body),
      headers: params.session.headers(
        {
          "Content-Type": "application/json",
          "X-CSRF-Token": params.session.csrfToken,
        },
        params.orgId
      ),
      method: "POST",
    }
  );
}
