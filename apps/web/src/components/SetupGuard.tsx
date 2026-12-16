import { Spinner } from "@nakama/ui/spinner";
import { Navigate, Outlet } from "react-router-dom";
import { useAppContext } from "@/context/use-app-context";
import { needsProviderSetup, useAppMode } from "@/lib/code-mode";
import { SETUP_PATH } from "@/lib/navigation";

export function SetupGuard() {
  const { health, loading, error } = useAppContext();
  const { mode } = useAppMode();

  if (loading) {
    return (
      <div className="flex h-svh items-center justify-center bg-background">
        <Spinner className="size-6 text-muted-foreground" />
      </div>
    );
  }

  if (error) {
    return <Outlet />;
  }

  // Removing the last provider must not lock existing users out of Settings.
  if (health?.userConfigured !== true) {
    return <Navigate replace to={SETUP_PATH} />;
  }

  if (needsProviderSetup(mode, health.providerConfigured === true)) {
    return <Navigate replace to={`${SETUP_PATH}?provider=1`} />;
  }

  return <Outlet />;
}
