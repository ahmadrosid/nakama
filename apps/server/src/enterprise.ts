import type { AuditRule } from "./http/audit-log-routes";
import type { ServerOptions } from "./http/context";
import type { HonoApp } from "./http/types";

// The enterprise build replaces this file.

export { OrgService as InstalledOrgService } from "./services/org-service";

export const ENTERPRISE_AUDIT_ROUTES: ReadonlyArray<
  readonly [string, AuditRule]
> = [];

export function registerEnterpriseRoutes(
  _app: HonoApp,
  _options: ServerOptions
): void {}

/** What to tell the operator at startup, or null when there is nothing wrong. */
export async function enterpriseWarning(): Promise<string | null> {
  return null;
}
