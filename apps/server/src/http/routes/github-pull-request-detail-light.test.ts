import { describe, expect, test } from "bun:test";
import {
  codeRequest,
  detailReply,
  fakeGh,
  ghArgument,
  HEAD_SHA,
  projectFolder,
  readDetail,
  setupFakeGh,
} from "./github-pull-requests-test-helpers";

setupFakeGh("nakama-github-pull-request-detail-light-test-");

describe.skipIf(process.platform === "win32")("light pull request read", () => {
  test("a light read holds no merge state and allows no action", async () => {
    const reply = detailReply();

    const {
      closingIssuesReferences: _issues,
      commits: _commits,
      latestReviews: _latest,
      mergeStateStatus: _merge,
      pendingReviews: _pending,
      reviewDecision: _decision,
      reviewRequests: _requests,
      ...lightRow
    } = reply.data.repository.pullRequest;

    const light = {
      data: { repository: { ...reply.data.repository, pullRequest: lightRow } },
    };

    fakeGh(`printf '%s' '${JSON.stringify(light)}'`);

    const query = new URLSearchParams({ light: "1", path: projectFolder() });
    const response = await codeRequest(`pull-requests/7?${query}`);

    expect(response.status).toBe(200);

    const { pullRequest } = await response.json();

    expect(pullRequest).toMatchObject({
      checks: [],
      headSha: HEAD_SHA,
      mergeStatus: "unknown",
      state: "open",
    });
    expect(Object.values(pullRequest.can).some(Boolean)).toBe(false);
    expect(ghArgument("full")).toBe("false");

    // A full read must not take a reply without them for a real one.
    expect((await readDetail()).status).toBe(502);
    expect(ghArgument("full")).toBe("true");
  });
});
