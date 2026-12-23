import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  argsFile,
  codeRequest,
  fakeGh,
  fakeGhReply,
  ghArgument,
  projectFolder,
  REPOSITORY,
  setupFakeGh,
} from "./github-pull-requests-test-helpers";

setupFakeGh("nakama-github-issue-suggestions-test-");

describe.skipIf(process.platform === "win32")(
  "GET /v1/code/github/suggestions",
  () => {
    const found = {
      __typename: "PullRequest",
      number: 12,
      state: "MERGED",
      title: "Speed",
    };

    const suggest = (params: Record<string, string>) =>
      codeRequest(
        `suggestions?${new URLSearchParams({ path: projectFolder(), ...params })}`
      );

    test("lists the people that can be mentioned", async () => {
      const people = [{ login: "dana", name: "Dana" }];

      fakeGhReply({
        data: { repository: { mentionableUsers: { nodes: people } } },
      });

      const response = await suggest({ kind: "people", search: "da" });

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        people,
        references: [],
        status: "ready",
      });
      expect(ghArgument("search")).toBe("da");
    });

    test("puts the exact number first and does not list it twice", async () => {
      fakeGhReply({
        data: {
          repository: {
            id: "R_1",
            issueOrPullRequest: {
              __typename: "Issue",
              number: 7,
              state: "OPEN",
              title: "Slow page",
            },
          },
          search: {
            nodes: [
              found,
              {
                __typename: "Issue",
                number: 7,
                state: "OPEN",
                title: "Slow page",
              },
            ],
          },
        },
      });

      const response = await suggest({ kind: "references", search: "7" });

      expect(await response.json()).toMatchObject({
        references: [
          { kind: "issue", number: 7, state: "open" },
          { kind: "pull-request", number: 12, state: "merged" },
        ],
        status: "ready",
      });
      expect(ghArgument("number")).toBe("7");
      expect(ghArgument("exact")).toBe("true");
    });

    test("keeps the search results when the number does not exist", async () => {
      fakeGh(
        `printf '%s' '${JSON.stringify({
          data: {
            repository: { id: "R_1", issueOrPullRequest: null },
            search: { nodes: [found] },
          },
          errors: [
            { path: ["repository", "issueOrPullRequest"], type: "NOT_FOUND" },
          ],
        })}'\nexit 1`
      );

      const response = await suggest({ kind: "references", search: "9999" });

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        references: [{ number: 12 }],
        status: "ready",
      });
    });

    test("keeps the search inside the project repository", async () => {
      fakeGhReply({
        data: { repository: { id: "R_1" }, search: { nodes: [] } },
      });

      await suggest({ kind: "references", search: 'a" repo:acme/other' });

      expect(ghArgument("search")).toBe(
        `repo:${REPOSITORY} "a  repo:acme/other" in:title sort:updated-desc`
      );
      expect(ghArgument("exact")).toBe("false");
    });

    test.each<[Record<string, string>]>([
      [{ kind: "teams" }],
      [{ kind: "people", search: "x".repeat(101) }],
    ])("refuses %j before it runs gh", async (params) => {
      fakeGh("exit 1");

      expect((await suggest(params)).status).toBe(400);
      expect(existsSync(argsFile())).toBe(false);
    });

    test("reports signed-out when gh has no login", async () => {
      fakeGh("exit 4");

      expect(await (await suggest({ kind: "people" })).json()).toEqual({
        people: [],
        references: [],
        status: "signed-out",
      });
    });
  }
);

describe.skipIf(process.platform === "win32")(
  "GET /v1/code/github/emojis",
  () => {
    const image = (file: string) =>
      `https://github.githubassets.com/images/icons/emoji/${file}.png?v8`;

    test("lists the emojis that have a character", async () => {
      fakeGhReply({
        100: image("unicode/1f4af"),
        "+1": image("unicode/1f44d"),
        england: image("unicode/1f3f4-e0067-e0062-e0065-e006e-e0067-e007f"),
        hash: image("unicode/0023-20e3"),
        heart: image("unicode/2764"),
        indonesia: image("unicode/1f1ee-1f1e9"),
        man_technologist: image("unicode/1f468-1f4bb"),
        octocat: image("octocat"),
        rainbow_flag: image("unicode/1f3f3-1f308"),
        smile: image("unicode/1f604"),
        weight_lifting_woman: image("unicode/1f3cb-2640"),
      });

      const response = await codeRequest("emojis");

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        emojis: [
          { emoji: "\u{1F44D}", name: "+1" },
          { emoji: "\u{1F4AF}", name: "100" },
          {
            emoji:
              "\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}",
            name: "england",
          },
          { emoji: "#\uFE0F\u20E3", name: "hash" },
          { emoji: "\u2764\uFE0F", name: "heart" },
          { emoji: "\u{1F1EE}\u{1F1E9}", name: "indonesia" },
          { emoji: "\u{1F468}\u200D\u{1F4BB}", name: "man_technologist" },
          { emoji: "\u{1F3F3}\uFE0F\u200D\u{1F308}", name: "rainbow_flag" },
          { emoji: "\u{1F604}", name: "smile" },
          {
            emoji: "\u{1F3CB}\uFE0F\u200D\u2640\uFE0F",
            name: "weight_lifting_woman",
          },
        ],
        status: "ready",
      });
    });

    test("reports signed-out when gh has no login", async () => {
      fakeGh("exit 4");

      expect(await (await codeRequest("emojis")).json()).toEqual({
        emojis: [],
        status: "signed-out",
      });
    });

    test("sends an error when gh fails for another reason", async () => {
      fakeGh("exit 1");

      expect((await codeRequest("emojis")).status).toBe(502);
    });
  }
);

describe.skipIf(process.platform === "win32")(
  "GET /v1/code/github/saved-replies",
  () => {
    test("lists the saved replies", async () => {
      const replies = [{ body: "Thank you", id: "SR_1", title: "Thanks" }];

      fakeGhReply({ data: { viewer: { savedReplies: { nodes: replies } } } });

      const response = await codeRequest("saved-replies");

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ replies, status: "ready" });
    });

    test("reports missing-scope when the login cannot read them", async () => {
      fakeGh(
        `printf '%s' '{"errors":[{"type":"INSUFFICIENT_SCOPES"}]}'\nexit 1`
      );

      const response = await codeRequest("saved-replies");

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        replies: [],
        status: "missing-scope",
      });
    });

    test("reports signed-out when gh has no login", async () => {
      fakeGh("exit 4");

      expect(await (await codeRequest("saved-replies")).json()).toEqual({
        replies: [],
        status: "signed-out",
      });
    });

    test("sends an error when gh fails for another reason", async () => {
      fakeGh("exit 1");

      expect((await codeRequest("saved-replies")).status).toBe(502);
    });
  }
);
