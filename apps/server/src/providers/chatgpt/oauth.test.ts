import { afterEach, describe, expect, jest, test } from "bun:test";
import { NakamaApiError } from "@nakama/core";
import type { ProviderJsonRecord } from "../shared";
import { asTestFetch } from "../test-helpers";
import {
  CHATGPT_JWT_CLAIM_PATH,
  clearChatgptRefreshes,
  fetchChatgptCodexModels,
  parseChatgptCodexModelsPayload,
  readChatgptAccountIdFromAccessToken,
  readChatgptPlanType,
  refreshChatgptOAuthToken,
} from "./oauth";

afterEach(clearChatgptRefreshes);

function buildJwt(payload: ProviderJsonRecord): string {
  const header = Buffer.from(
    JSON.stringify({ alg: "none", typ: "JWT" })
  ).toString("base64url");

  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");

  return `${header}.${body}.signature`;
}

describe("fetchChatgptCodexModels", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("refreshes a rejected token despite a future expiry and saves it before retrying", async () => {
    const accessToken = buildJwt({
      [CHATGPT_JWT_CLAIM_PATH]: { chatgpt_account_id: "acct_1" },
    });

    let saved = false;
    let modelRequests = 0;
    let refreshRequests = 0;
    // SAFETY: The mock returns a native Response and accepts the standard fetch arguments used by this test.
    globalThis.fetch = (async (input, init) => {
      if (String(input).includes("/oauth/token")) {
        refreshRequests++;
        expect(
          new URLSearchParams(String(init?.body)).get("refresh_token")
        ).toBe("refresh");

        return Response.json({
          access_token: accessToken,
          expires_in: 3600,
          refresh_token: "replacement",
        });
      }

      modelRequests++;

      if (modelRequests === 1) {
        return new Response(null, { status: 401 });
      }

      expect(saved).toBe(true);
      expect(new Headers(init?.headers).get("Authorization")).toBe(
        `Bearer ${accessToken}`
      );

      return Response.json({ models: [{ slug: "gpt-5.4" }] });
    }) as typeof fetch;

    const models = await fetchChatgptCodexModels(
      {
        accessToken: "rejected-token",
        accountId: "acct_1",
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        refreshToken: "refresh",
      },
      (oauth) => {
        expect(oauth.accessToken).toBe(accessToken);
        expect(oauth.refreshToken).toBe("replacement");
        saved = true;

        return Promise.resolve();
      }
    );

    expect(models.map((model) => model.id)).toEqual(["gpt-5.4"]);
    expect(modelRequests).toBe(2);
    expect(refreshRequests).toBe(1);
  });

  test("throws when Codex returns an error status", async () => {
    globalThis.fetch = asTestFetch(
      async () => new Response("nope", { status: 403 })
    );

    const { fetchChatgptCodexModels } = await import("./oauth");

    await expect(
      fetchChatgptCodexModels({
        accessToken: "token",
        accountId: "acct_1",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        refreshToken: "refresh",
      })
    ).rejects.toThrow("ChatGPT models failed (403)");
  });

  test.each(["refresh rejected", "retry rejected"])(
    "stops when %s and asks for reconnection",
    async (failure) => {
      let modelRequests = 0;
      let refreshRequests = 0;
      let saved = 0;
      // SAFETY: The mock returns a native Response and accepts the standard fetch arguments used by this test.
      globalThis.fetch = (async (input) => {
        if (String(input).includes("/oauth/token")) {
          refreshRequests++;

          if (failure === "refresh rejected") {
            return new Response(null, { status: 400 });
          }

          return Response.json({
            access_token: buildJwt({
              [CHATGPT_JWT_CLAIM_PATH]: { chatgpt_account_id: "acct_1" },
            }),
            expires_in: 3600,
            refresh_token: "replacement",
          });
        }

        modelRequests++;

        return new Response(null, { status: 401 });
      }) as typeof fetch;
      await expect(
        fetchChatgptCodexModels(
          {
            accessToken: "rejected",
            accountId: "acct_1",
            expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
            refreshToken: "refresh",
          },
          () => {
            saved++;

            return Promise.resolve();
          }
        )
      ).rejects.toMatchObject({
        code: "chatgpt_sign_in_expired",
        status: 400,
      });
      expect(refreshRequests).toBe(1);
      expect(modelRequests).toBe(failure === "refresh rejected" ? 1 : 2);
      expect(saved).toBe(failure === "refresh rejected" ? 0 : 1);
    }
  );

  test("keeps a failed token save apart from an expired sign-in", async () => {
    const saveError = new Error("Config write failed");
    // SAFETY: The mock returns a native Response and accepts the standard fetch arguments used by this test.
    globalThis.fetch = (async (input) =>
      String(input).includes("/oauth/token")
        ? Response.json({
            access_token: buildJwt({
              [CHATGPT_JWT_CLAIM_PATH]: { chatgpt_account_id: "acct_1" },
            }),
            expires_in: 3600,
            refresh_token: "replacement",
          })
        : new Response(null, { status: 401 })) as typeof fetch;

    await expect(
      fetchChatgptCodexModels(
        {
          accessToken: "rejected",
          accountId: "acct_1",
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
          refreshToken: "save-fails",
        },
        () => Promise.reject(saveError)
      )
    ).rejects.toBe(saveError);
  });
});

describe("parseChatgptCodexModelsPayload", () => {
  test("reads slug, display name, and skips unsupported models", () => {
    expect(
      parseChatgptCodexModelsPayload({
        models: [
          { display_name: "GPT-5.4", slug: "gpt-5.4" },
          { id: "hidden", supported_in_api: false },
          { display_name: "GPT-5.4 mini", slug: "gpt-5.4-mini" },
        ],
      })
    ).toEqual([
      { id: "gpt-5.4", name: "GPT-5.4", supportsVision: true },
      { id: "gpt-5.4-mini", name: "GPT-5.4 mini", supportsVision: true },
    ]);
  });
});

describe("readChatgptAccountIdFromAccessToken", () => {
  test("returns null when claim is missing", () => {
    expect(readChatgptAccountIdFromAccessToken(buildJwt({}))).toBeNull();
  });

  test.each([1])(
    "still reads the account id when the plan type is %p",
    (planType) => {
      const token = buildJwt({
        [CHATGPT_JWT_CLAIM_PATH]: {
          chatgpt_account_id: "acct_123",
          chatgpt_plan_type: planType,
        },
      });

      expect(readChatgptAccountIdFromAccessToken(token)).toBe("acct_123");
      expect(readChatgptPlanType({ accessToken: token })).toBeUndefined();
    }
  );
});

describe("readChatgptPlanType", () => {
  test.each(["free"])("reads plan type %s", (plan) => {
    const token = buildJwt({
      [CHATGPT_JWT_CLAIM_PATH]: { chatgpt_plan_type: plan },
    });

    expect(readChatgptPlanType({ accessToken: token })).toBe(plan);
  });

  test("returns nothing when the claim or the token is missing", () => {
    expect(readChatgptPlanType({ accessToken: buildJwt({}) })).toBeUndefined();
    expect(readChatgptPlanType(null)).toBeUndefined();
  });

  test("returns nothing for an empty plan type", () => {
    const token = buildJwt({
      [CHATGPT_JWT_CLAIM_PATH]: { chatgpt_plan_type: "" },
    });

    expect(readChatgptPlanType({ accessToken: token })).toBeUndefined();
  });

  test.each(["not-a-jwt", `a.${Buffer.from("{").toString("base64url")}.c`])(
    "returns nothing for a malformed token %s",
    (accessToken) => {
      expect(readChatgptPlanType({ accessToken })).toBeUndefined();
    }
  );
});

describe("completeChatgptDeviceAuth", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("exchanges device auth for oauth credentials", async () => {
    const token = buildJwt({
      [CHATGPT_JWT_CLAIM_PATH]: {
        chatgpt_account_id: "acct_456",
      },
    });

    // SAFETY: The mock returns a native Response and accepts the standard fetch arguments used by this test.
    globalThis.fetch = (async (input, init) => {
      const url = String(input);

      if (url.includes("/deviceauth/token")) {
        return new Response(
          JSON.stringify({
            authorization_code: "auth-code",
            code_verifier: "verifier",
          }),
          { status: 200 }
        );
      }

      if (url.includes("/oauth/token")) {
        expect(init?.method).toBe("POST");

        return new Response(
          JSON.stringify({
            access_token: token,
            expires_in: 3600,
            refresh_token: "refresh-token",
          }),
          { status: 200 }
        );
      }

      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const { completeChatgptDeviceAuth } = await import("./oauth");

    const result = await completeChatgptDeviceAuth(
      {
        deviceAuthId: "device-auth-id",
        intervalSeconds: 0,
        userCode: "ABCD-1234",
      },
      { timeoutMs: 1000 }
    );

    expect(result.accountId).toBe("acct_456");
    expect(result.refreshToken).toBe("refresh-token");
    expect(result.accessToken).toBe(token);
  });
});

describe("refreshChatgptOAuthToken", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("redeems a refresh token once when calls race", async () => {
    let refreshRequests = 0;
    // SAFETY: The mock returns a native Response and accepts the standard fetch arguments used by this test.
    globalThis.fetch = (async (_input: RequestInfo | URL) => {
      refreshRequests++;

      return Response.json({
        access_token: buildJwt({
          [CHATGPT_JWT_CLAIM_PATH]: { chatgpt_account_id: "acct_1" },
        }),
        expires_in: 3600,
        refresh_token: `replacement-${refreshRequests}`,
      });
    }) as typeof fetch;

    const [first, second] = await Promise.all([
      refreshChatgptOAuthToken("shared"),
      refreshChatgptOAuthToken("shared"),
    ]);

    expect(refreshRequests).toBe(1);
    expect(second).toEqual(first);

    // A late call still holds the spent token, so it gets the same tokens.
    expect(await refreshChatgptOAuthToken("shared")).toEqual(first);
    expect(refreshRequests).toBe(1);
  });

  test("a failed redeem is not kept, so the next call tries again", async () => {
    let refreshRequests = 0;
    // SAFETY: The mock returns a native Response and accepts the standard fetch arguments used by this test.
    globalThis.fetch = (async (_input: RequestInfo | URL) => {
      refreshRequests++;

      return refreshRequests === 1
        ? new Response(null, { status: 503 })
        : Response.json({
            access_token: buildJwt({
              [CHATGPT_JWT_CLAIM_PATH]: { chatgpt_account_id: "acct_1" },
            }),
            expires_in: 3600,
            refresh_token: "replacement",
          });
    }) as typeof fetch;

    await expect(refreshChatgptOAuthToken("redeem-fails")).rejects.toThrow();
    expect((await refreshChatgptOAuthToken("redeem-fails")).refreshToken).toBe(
      "replacement"
    );
    expect(refreshRequests).toBe(2);
  });

  test("a call that joins a refresh still saves the new tokens", async () => {
    let refreshRequests = 0;
    // SAFETY: The mock returns a native Response and accepts the standard fetch arguments used by this test.
    globalThis.fetch = (async (_input: RequestInfo | URL) => {
      refreshRequests++;

      return Response.json({
        access_token: buildJwt({
          [CHATGPT_JWT_CLAIM_PATH]: { chatgpt_account_id: "acct_1" },
        }),
        expires_in: 3600,
        refresh_token: `replacement-${refreshRequests}`,
      });
    }) as typeof fetch;

    const saved: string[] = [];

    // The first call has nothing to save with.
    await Promise.all([
      refreshChatgptOAuthToken("join"),
      refreshChatgptOAuthToken("join", async (oauth) => {
        saved.push(oauth.refreshToken);
      }),
    ]);

    expect(refreshRequests).toBe(1);
    expect(saved).toEqual(["replacement-1"]);
  });

  test("a call that joins during a save waits for it and does not save again", async () => {
    let refreshRequests = 0;
    // SAFETY: The mock returns a native Response and accepts the standard fetch arguments used by this test.
    globalThis.fetch = (async (_input: RequestInfo | URL) => {
      refreshRequests++;

      return Response.json({
        access_token: buildJwt({
          [CHATGPT_JWT_CLAIM_PATH]: { chatgpt_account_id: "acct_1" },
        }),
        expires_in: 3600,
        refresh_token: `replacement-${refreshRequests}`,
      });
    }) as typeof fetch;

    const events: string[] = [];
    const saveStarted = Promise.withResolvers<void>();
    const finishSave = Promise.withResolvers<void>();

    const first = refreshChatgptOAuthToken("during-save", async () => {
      saveStarted.resolve();
      await finishSave.promise;
      events.push("first saved");
    });

    await saveStarted.promise;

    const second = refreshChatgptOAuthToken("during-save", async () => {
      events.push("second saved");
    }).then((oauth) => {
      events.push("second done");

      return oauth;
    });

    finishSave.resolve();

    await first;
    expect((await second).refreshToken).toBe("replacement-1");
    expect(events).toEqual(["first saved", "second done"]);
    expect(refreshRequests).toBe(1);
  });

  test("a failed save fails only its call, and the next call saves", async () => {
    let refreshRequests = 0;
    // SAFETY: The mock returns a native Response and accepts the standard fetch arguments used by this test.
    globalThis.fetch = (async (_input: RequestInfo | URL) => {
      refreshRequests++;

      return Response.json({
        access_token: buildJwt({
          [CHATGPT_JWT_CLAIM_PATH]: { chatgpt_account_id: "acct_1" },
        }),
        expires_in: 3600,
        refresh_token: `replacement-${refreshRequests}`,
      });
    }) as typeof fetch;

    const saveError = new Error("Config write failed");
    const saved: string[] = [];
    const saveStarted = Promise.withResolvers<void>();
    const finishSave = Promise.withResolvers<void>();

    const first = refreshChatgptOAuthToken("save-fails-once", async () => {
      saveStarted.resolve();
      await finishSave.promise;
    });

    await saveStarted.promise;

    const second = refreshChatgptOAuthToken(
      "save-fails-once",
      async (oauth) => {
        saved.push(oauth.refreshToken);
      }
    );

    finishSave.reject(saveError);

    await expect(first).rejects.toBe(saveError);
    expect((await second).refreshToken).toBe("replacement-1");
    expect(saved).toEqual(["replacement-1"]);

    // A late call after a good save does not save again.
    await refreshChatgptOAuthToken("save-fails-once", async (oauth) => {
      saved.push(oauth.refreshToken);
    });

    expect(saved).toEqual(["replacement-1"]);
    expect(refreshRequests).toBe(1);
  });

  test("a stalled save times out as a save error, not an expired sign-in", async () => {
    jest.useFakeTimers();

    try {
      // SAFETY: The mock returns a native Response and accepts the standard fetch arguments used by this test.
      globalThis.fetch = (async (_input: RequestInfo | URL) =>
        Response.json({
          access_token: buildJwt({
            [CHATGPT_JWT_CLAIM_PATH]: { chatgpt_account_id: "acct_1" },
          }),
          expires_in: 3600,
          refresh_token: "replacement",
        })) as typeof fetch;

      const saveStarted = Promise.withResolvers<void>();

      const stalled = refreshChatgptOAuthToken("save-stalls", () => {
        saveStarted.resolve();

        return new Promise<void>(() => undefined);
      });

      stalled.catch(() => undefined);
      await saveStarted.promise;
      jest.advanceTimersByTime(30_000);

      await expect(stalled).rejects.toBeInstanceOf(NakamaApiError);
      await expect(stalled).rejects.toMatchObject({ status: 504 });
    } finally {
      jest.useRealTimers();
    }
  });
});
