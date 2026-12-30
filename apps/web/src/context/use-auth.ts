import type { OrgPermission } from "@nakama/core/contract";
import { useContext } from "react";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { hasOrgPermission } from "@/lib/org-roles";

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);

  if (!value) {
    throw new Error("useAuth must be used within AuthProvider");
  }

  return value;
}

/** True for a platform admin too, as on the routes that admit one. */
export function useHasOrgPermission(permission: OrgPermission): boolean {
  const { activeOrg, user } = useAuth();

  return (
    user?.isPlatformAdmin === true || hasOrgPermission(activeOrg, permission)
  );
}
