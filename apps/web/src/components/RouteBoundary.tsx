import { Button } from "@nakama/ui/button";
import { Spinner } from "@nakama/ui/spinner";
import { cn } from "@nakama/ui/utils";
import { Component, type ReactNode, Suspense } from "react";
import {
  type RouteErrorState,
  routeErrorStateFromResetKey,
  shouldReloadAfterRouteError,
} from "@/components/route-error-state";
import { reportClientError } from "@/lib/client-errors";

interface RouteBoundaryProps {
  children: ReactNode;
  fullScreen?: boolean;
  resetKey?: string;
}

class RouteErrorBoundary extends Component<
  RouteBoundaryProps,
  RouteErrorState
> {
  state: RouteErrorState = { failed: false };

  static getDerivedStateFromError(
    error: Error
  ): Pick<RouteErrorState, "failed" | "error"> {
    return { error: error?.message ?? String(error), failed: true };
  }

  static getDerivedStateFromProps(
    props: RouteBoundaryProps,
    state: RouteErrorState
  ): Partial<RouteErrorState> | null {
    return routeErrorStateFromResetKey(props.resetKey, state);
  }

  componentDidCatch(error: Error, errorInfo: { componentStack?: string }) {
    console.error(
      "RouteErrorBoundary caught error:",
      error?.message,
      errorInfo?.componentStack
    );

    if (shouldReloadAfterRouteError(error?.message, sessionStorage)) {
      window.location.reload();

      return;
    }

    reportClientError(error);
  }

  render() {
    if (this.state.failed) {
      return (
        <RouteLoadError
          error={this.state.error}
          fullScreen={this.props.fullScreen}
        />
      );
    }

    return this.props.children;
  }
}

function RouteLoading({ fullScreen }: { fullScreen?: boolean }) {
  return (
    <div
      className={cn(
        "flex items-center justify-center bg-background",
        fullScreen ? "h-svh" : "h-full min-h-40"
      )}
    >
      <Spinner className="size-6 text-muted-foreground" />
    </div>
  );
}

function RouteLoadError({
  fullScreen,
  error,
}: {
  fullScreen?: boolean;
  error?: string;
}) {
  return (
    <div
      className={cn(
        "flex items-center justify-center bg-background",
        fullScreen ? "h-svh" : "h-full min-h-40"
      )}
      role="alert"
    >
      <div className="flex flex-col items-center gap-3 px-4 text-center">
        <p className="font-medium">This page couldn’t be loaded.</p>
        {error ? (
          <p className="max-w-md rounded bg-destructive/10 p-2 font-mono text-destructive text-xs">
            {error}
          </p>
        ) : null}
        <Button onClick={() => window.location.reload()} type="button">
          Reload
        </Button>
      </div>
    </div>
  );
}

export function RouteBoundary({
  children,
  fullScreen,
  resetKey,
}: RouteBoundaryProps) {
  return (
    <RouteErrorBoundary fullScreen={fullScreen} resetKey={resetKey}>
      <Suspense fallback={<RouteLoading fullScreen={fullScreen} />}>
        {children}
      </Suspense>
    </RouteErrorBoundary>
  );
}
