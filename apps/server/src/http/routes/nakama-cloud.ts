import { randomBytes } from "node:crypto";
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
  const { agent, authService, databaseAdapter, orgService } = options;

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

    if (!cloud.signedIn || cloud.needsSignIn) {
      return c.json({ error: "Sign in to Nakama Cloud first." }, 409);
    }

    // A new install has no person yet. The Cloud sign-in is the account, so
    // make the person and the organization from it and ask for no password.
    if (
      cloud.account &&
      orgService &&
      (await databaseAdapter.countHumanUsers()) === 0
    ) {
      const orgName = cloud.orgName?.trim() || "My organization";

      const { organization, user } = await orgService.bootstrapInitialSetup({
        admin: {
          email: cloud.account,
          name: cloud.account.split("@")[0] ?? cloud.account,
          // Nobody knows this password: the person signs in through Cloud.
          passwordHash: await authService.hashPassword(
            randomBytes(32).toString("base64url")
          ),
          phone: "",
        },
        organization: {
          name: orgName,
          slug:
            orgName
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, "-")
              .replace(/^-|-$/g, "") || "organization",
        },
      });

      const session = await createBrowserSessionResponse(
        authService,
        databaseAdapter,
        user,
        { activeOrgId: organization.id, request: c.req.raw }
      );

      c.set("auditResourceId", user.id);

      return c.body(null, { headers: session.headers, status: 204 });
    }

    const people = (await databaseAdapter.listPlatformAdminUsers()).filter(
      (user) => user.id !== LOCAL_CLIENT_USER_ID && !user.disabledAt
    );

    const [person] = people;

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
