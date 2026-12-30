import type { OrgPermission } from "@nakama/core/contract";
import { Spinner } from "@nakama/ui/spinner";
import { Navigate, Outlet } from "react-router-dom";
import { useAuth } from "@/context/use-auth";
import { hasOrgPermission } from "@/lib/org-roles";

export function PlatformAdminGuard({
  allowOrgAdmin = false,
  permission,
}: {
  allowOrgAdmin?: boolean;
  /** Also admits people whose role has this permission. */
  permission?: OrgPermission;
} = {}) {
  const { user, activeOrg, isLoading } = useAuth();

  if (isLoading) {
    return (
      <div className="flex h-svh items-center justify-center bg-background">
        <Spinner className="size-6 text-muted-foreground" />
      </div>
    );
  }

  const allowed =
    user?.isPlatformAdmin === true ||
    (allowOrgAdmin && activeOrg?.role === "admin") ||
    (permission !== undefined && hasOrgPermission(activeOrg, permission));

  if (!allowed) {
    return <Navigate replace to="/chat" />;
  }

  return <Outlet />;
}
