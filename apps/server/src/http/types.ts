import type { OpenAPIHono } from "@hono/zod-openapi";
import type { RequestIdVariables } from "hono/request-id";
import type { CodeTerminalSocketData } from "../services/code-terminals";
import type { CaptureSocketData } from "../services/google-meet/service";
import type { RequestAuthContext } from "./shared";

/** Data on each socket of the main server: Meet capture or a Code mode shell. */
export type ServerSocketData = CaptureSocketData | CodeTerminalSocketData;

/**
 * What the rate limiter needs from Bun's `Server`, kept structural so the HTTP
 * layer does not depend on the runtime type.
 */
type RequestAddressSource = {
  requestIP?: (request: Request) => { address: string } | null;
  upgrade?: (request: Request, options: { data: ServerSocketData }) => boolean;
};

export type AppEnv = {
  Bindings: {
    server?: RequestAddressSource;
  };
  Variables: RequestIdVariables & {
    /** Resource id a route resolved itself, for the audit row. */
    auditResourceId?: string;
    auth: RequestAuthContext;
  };
};

export type HonoApp = OpenAPIHono<AppEnv>;
