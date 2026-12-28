import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { CODE_PULL_REQUEST_REPOSITORY_CHANGED } from "@nakama/core";
import { createInMemoryDatabaseAdapter } from "@nakama/db";
import {
  argsFile,
  codeRequest,
  compare,
  fakeCompare,
  fakeGh,
  fakeGhReply,
  fakeGhWrite,
  fork,
  ghArgument,
  inputFile,
  jq,
  projectFolder,
  REPOSITORY,
  saveProject,
  setupFakeGh,
} from "./github-pull-requests-test-helpers";

function branches(search = "") {
  return codeRequest(
    `pull-request-branches?${new URLSearchParams({ path: projectFolder(), search })}`
  );
}

function create(
  overrides = {},
  member = false,
  databaseAdapter?: ReturnType<typeof createInMemoryDatabaseAdapter>,
  signal?: AbortSignal
) {
  return codeRequest("pull-requests", {
    body: {
      assignees: [],
      base: "main",
      body: "@text written by the author",
      draft: true,
      head: "topic/#100%",
      headRepository: REPOSITORY,
      labels: [],
      path: projectFolder(),
      repository: REPOSITORY,
      reviewers: [],
      title: " Add feature ",
      ...overrides,
    },
    databaseAdapter,
    member,
    signal,
  });
}

function branchReply(
  templates: { body: string; filename: string }[],
  basePermission = "TRIAGE",
  headPermission = "WRITE"
) {
  fakeGhReply({
    data: {
      base: {
        defaultBranchRef: { name: "main" },
        pullRequestTemplates: templates,
        refs: null,
        viewerPermission: basePermission,
      },
      head: {
        refs: {
          nodes: [
            { name: "older", target: { committedDate: "2026-06-01" } },
            { name: "newer", target: { committedDate: "2026-07-01" } },
          ],
          totalCount: 317,
        },
        viewerPermission: headPermission,
      },
      viewer: { login: "ana" },
    },
  });
}

setupFakeGh("nakama-pr-create-");

describe.skipIf(process.platform === "win32" || !jq)(
  "pull request create",
  () => {
    test("reads origin branches, orders by date, and reads a case-insensitive template", async () => {
      branchReply([{ body: "Summary", filename: "Pull_Request_Template.md" }]);

      const response = await branches("@branches");
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        defaultBase: "main",
        headRepository: REPOSITORY,
        heads: [
          { name: "newer", updatedAt: "2026-07-01" },
          { name: "older", updatedAt: "2026-06-01" },
        ],
        hiddenBases: 0,
        hiddenHeads: 315,
        repository: REPOSITORY,
        template: "Summary",
        viewer: "ana",
      });
      expect(ghArgument("search")).toBe("@branches");
    });

    test("reads permissions from the correct side of a fork", async () => {
      fork();
      branchReply([], "READ", "WRITE");
      expect(await (await branches()).json()).toMatchObject({
        canCreate: true,
        canTriage: false,
        headRepository: REPOSITORY,
        repository: "upstream/app",
        template: "",
      });
      expect(ghArgument("headOwner")).toBe("acme");
      expect(ghArgument("owner")).toBe("upstream");

      branchReply([], "TRIAGE", "READ");
      expect(await (await branches()).json()).toMatchObject({
        canCreate: false,
        canTriage: true,
      });
    });

    test("falls back to the base if origin is outside GitHub", async () => {
      saveProject("https://git.example.com/acme/billing-api.git");
      fork();
      branchReply([
        {
          body: "Do not use",
          filename: ".github/PULL_REQUEST_TEMPLATE/pull_request_template.md",
        },
      ]);
      expect(await (await branches()).json()).toMatchObject({
        headRepository: "upstream/app",
        template: "",
      });
    });

    test("handles a project without a GitHub remote", async () => {
      saveProject(null);
      expect(await (await branches()).json()).toMatchObject({
        headRepository: null,
        repository: null,
        status: "no-remote",
      });
    });

    test("rejects names that are not Git branches", async () => {
      for (const name of [
        "has space",
        "-flag",
        "x..y",
        "x@{1}",
        "x/.y",
        "x.lock/y",
      ]) {
        expect((await compare(name)).status).toBe(400);
      }

      expect((await create({ head: "-flag" })).status).toBe(400);
    });

    test("guards create with Code mode, org admin, saved project and both current remotes", async () => {
      expect((await create({}, true)).status).toBe(403);
      expect((await create({ path: "/unsaved" })).status).toBe(404);
      expect((await create({ body: "x".repeat(512 * 1024) })).status).toBe(413);
      fork();
      fakeGhReply({ number: 1 });
      expect((await create()).status).toBe(409);

      const changedHead = await create({
        headRepository: "old/repo",
        repository: "upstream/app",
      });

      expect(changedHead.status).toBe(409);
      expect(await changedHead.json()).toMatchObject({
        code: CODE_PULL_REQUEST_REPOSITORY_CHANGED,
      });
      expect(existsSync(argsFile())).toBe(false);
      process.env.NAKAMA_DESKTOP = "0";
      expect((await create()).status).toBe(404);
    });

    test("returns the number after a reviewer update fails and sends form values as JSON", async () => {
      fork();
      fakeGh(`case "$2" in repos/upstream/app) printf '%s' '{"full_name":"upstream/app"}'; exit 0 ;; repos/acme/billing-api) printf '%s' '{"full_name":"acme/billing-renamed"}'; exit 0 ;; esac
case "$4" in
  */pulls) /bin/cat > '${inputFile()}'; printf '%s' '{"number":42}' ;;
  */issues/42) /bin/cat > '${inputFile()}.issue'; printf '%s' '{"assignees":["Ana"],"labels":["@label"]}' ;;
  */requested_reviewers) /bin/cat > '${inputFile()}.review'; exit 1 ;;
esac`);
      const database = createInMemoryDatabaseAdapter();

      const response = await create(
        {
          assignees: ["ana"],
          labels: ["@label"],
          repository: "upstream/app",
          reviewers: ["lee"],
        },
        false,
        database
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        failed: ["reviewers"],
        number: 42,
      });
      expect(JSON.parse(readFileSync(inputFile(), "utf8"))).toEqual({
        base: "main",
        body: "@text written by the author",
        draft: true,
        head: "acme:topic/#100%",
        head_repo: "billing-renamed",
        title: "Add feature",
      });
      expect(JSON.parse(readFileSync(`${inputFile()}.issue`, "utf8"))).toEqual({
        assignees: ["ana"],
        labels: ["@label"],
      });
      expect(JSON.parse(readFileSync(`${inputFile()}.review`, "utf8"))).toEqual(
        {
          reviewers: ["lee"],
        }
      );
      expect(
        (await database.listAuditEvents({ action: "code_pull_request.create" }))
          .events
      ).toMatchObject([
        { outcome: "success", resourceId: "upstream/app#42", status: 200 },
      ]);
    });

    test("names the assignees and labels that GitHub left out of a successful update", async () => {
      fakeGhWrite(`case "$4" in
  */pulls) printf '%s' '{"number":42}' ;;
  */issues/42) printf '%s' '{"assignees":["ana"],"labels":[]}' ;;
esac`);

      const response = await create({
        assignees: ["ana", "lee"],
        labels: ["bug"],
      });

      expect(await response.json()).toEqual({
        failed: ["assignees", "labels"],
        number: 42,
      });
    });

    test("creates in the current repository after a transfer", async () => {
      fakeGh(`case "$2" in repos/${REPOSITORY}) printf '%s' '{"full_name":"New-Owner/Billing"}'; exit 0 ;; esac
case "$4" in
  repos/new-owner/billing/pulls) /bin/cat > '${inputFile()}'; printf '%s' '{"number":42}' ;;
  repos/new-owner/billing/issues/42) printf '%s' '{"assignees":["ana"],"labels":[]}' ;;
  *) printf '%s' '{"message":"Temporary Redirect"}'; exit 1 ;;
esac`);

      const response = await create({ assignees: ["ana"] });

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ failed: [], number: 42 });

      const sent = JSON.parse(readFileSync(inputFile(), "utf8"));
      expect(sent.head).toBe("new-owner:topic/#100%");
      expect(sent).not.toHaveProperty("head_repo");
    });

    const POLL_MS = 10;

    test("a create already sent to GitHub completes after the client disconnects", async () => {
      const release = `${inputFile()}.release`;

      fakeGhWrite(`i=0
while [ ! -f '${release}' ] && [ "$i" -lt 100 ]; do
  /bin/sleep 0.05
  i=$((i+1))
done
[ -f '${release}' ] || exit 1
printf '%s' '{"number":81}'`);
      const controller = new AbortController();
      const response = create({}, false, undefined, controller.signal);

      const deadline = Date.now() + 3500;

      while (!existsSync(inputFile()) && Date.now() < deadline) {
        await Bun.sleep(POLL_MS);
      }

      expect(existsSync(inputFile())).toBe(true);
      controller.abort();
      writeFileSync(release, "");
      expect(await (await response).json()).toEqual({ failed: [], number: 81 });
    });

    test("rate limits are distinct from permissions in the new routes", async () => {
      const limited =
        'printf \'%s\' \'{"status":"403","message":"API rate limit exceeded"}\'; exit 1';

      fakeGh(limited);
      expect((await branches()).status).toBe(429);
      expect((await create()).status).toBe(429);
      fakeCompare(limited);
      expect((await compare()).status).toBe(429);

      fakeGhWrite("printf '%s' '{\"status\":\"404\"}'; exit 1");
      expect((await create()).status).toBe(403);
    });

    test("the branches route uses partial data when only the template failed", async () => {
      const payload = {
        data: {
          base: {
            defaultBranchRef: { name: "main" },
            refs: null,
            viewerPermission: "TRIAGE",
          },
          head: { refs: null, viewerPermission: "WRITE" },
          viewer: { login: "ana" },
        },
        errors: [{ path: ["base", "pullRequestTemplates"], type: "FORBIDDEN" }],
      };

      fakeGh(`printf '%s' '${JSON.stringify(payload)}'; exit 1`);

      expect(await (await branches()).json()).toMatchObject({
        canCreate: true,
        canTriage: true,
        defaultBase: "main",
        status: "ready",
        template: "",
      });
    });

    test("signed-out reads return the GitHub CLI path", async () => {
      fakeGh("exit 4");

      for (const response of await Promise.all([branches(), compare()])) {
        expect(await response.json()).toMatchObject({
          ghPath: expect.stringMatching(/\/gh$/),
          status: "signed-out",
        });
      }
    });

    test.each([
      "A pull request already exists for acme:topic.",
      "No commits between main and acme:topic.",
      "Draft pull requests are not supported in this repository.",
    ])(
      "returns a conflict for GitHub validation failure %s",
      async (message) => {
        fakeGhWrite(
          `printf '%s' '${JSON.stringify({
            errors: [{ message }],
            message: "Validation failed",
            status: "422",
          })}'; exit 1`
        );
        const response = await create();
        expect(response.status).toBe(409);
      }
    );
  }
);
