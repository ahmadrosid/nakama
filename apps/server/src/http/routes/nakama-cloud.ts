import { z } from "@hono/zod-openapi";
import { LOCAL_CLIENT_USER_ID } from "@nakama/core/local-auth";
import type { ServerOptions } from "../context";
import { requirePlatformAdminFromContext } from "../org-guards";
import {
  createBrowserSessionResponse,
  getRequestAuth,
  readJson,
} from "../shared";
import type { HonoApp } from "../types";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const signInRequestSchema = z.object({
  // HTTPS, or plain HTTP only to this computer: passes and prompts travel here.
  cloudUrl: z.url().refine((value) => {
    const url = new URL(value);

    return (
      url.protocol === "https:" ||
      (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname))
    );
  }),
  computerName: z.string().trim().max(100).optional(),
});

/**
 * This computer's own sign-in to Nakama Cloud, used by the desktop app on its
 * local server. Local token or platform admin: it changes the providers.
 */
export function registerNakamaCloudSignInRoutes(
  app: HonoApp,
  options: ServerOptions
): void {
  const { agent, authService, databaseAdapter } = options;

  // The desktop app calls with this computer's local token (a 0600 file).
  const requireThisComputer = (c: Parameters<typeof getRequestAuth>[0]) => {
    const auth = getRequestAuth(c);

    if (auth.mode !== "local-token") {
      requirePlatformAdminFromContext(c);
    }
  };

  app.get("/v1/nakama-cloud", (c) => {
    requireThisComputer(c);

    return c.json(agent.nakamaCloudStatus(), 200);
  });

  app.post("/v1/nakama-cloud/sign-in", async (c) => {
    requireThisComputer(c);

    const request = signInRequestSchema.safeParse(
      await readJson(c.req.raw, z.unknown())
    );

    if (!request.success) {
      return c.json({ error: "Enter the server address." }, 400);
    }

    return c.json(await agent.startNakamaCloudSignIn(request.data), 200);
  });

  // After a Cloud sign-in, Nakama Desktop signs its own window in to this
  // computer's account, so the person does not type a second password. Only
  // the desktop's server, its local token, and an install with one person.
  app.post("/v1/nakama-cloud/session", async (c) => {
    if (
      process.env.NAKAMA_DESKTOP !== "1" ||
      getRequestAuth(c).mode !== "local-token"
    ) {
      return c.json({ error: "Not found" }, 404);
    }

    if (!(authService && databaseAdapter)) {
      return c.json({ error: "Authentication not configured" }, 500);
    }

    const cloud = agent.nakamaCloudStatus();

    // A computer the cloud removed is still saved, but it is not signed in.
    if (!cloud.signedIn || cloud.needsSignIn) {
      return c.json({ error: "Sign in to Nakama Cloud first." }, 409);
    }

    const people = (await databaseAdapter.listPlatformAdminUsers()).filter(
      (user) => user.id !== LOCAL_CLIENT_USER_ID && !user.disabledAt
    );

    const [person] = people;

    // With two or more people, the app cannot know whose account to open.
    // An account with MFA or a passkey keeps its own sign-in.
    if (
      !person ||
      people.length !== 1 ||
      (await databaseAdapter.countHumanUsers()) !== 1 ||
      person.mfaEnabled ||
      (await databaseAdapter.listPasskeys(person.id)).length > 0
    ) {
      return c.json({ error: "Sign in with this computer's account." }, 409);
    }

    const session = await createBrowserSessionResponse(
      authService,
      databaseAdapter,
      person,
      { request: c.req.raw }
    );

    c.set("auditResourceId", person.id);

    return c.body(null, { headers: session.headers, status: 204 });
  });

  app.delete("/v1/nakama-cloud", async (c) => {
    requireThisComputer(c);
    await agent.signOutNakamaCloud();

    return c.body(null, 204);
  });
}
