import type { ReactNode } from "react";
import { useAppContext } from "@/context/use-app-context";
import { useTheme } from "@/context/use-theme";
import { markLogoSrc } from "@/lib/theme";

interface SetupLayoutProps {
  children: ReactNode;
}

export function SetupLayout({ children }: SetupLayoutProps) {
  const { error } = useAppContext();
  const { resolvedTheme } = useTheme();

  return (
    <div className="flex h-svh flex-col overflow-hidden bg-background">
      {error ? (
        <div className="shrink-0 border-red-200 border-b bg-red-50 px-6 py-3 text-red-800 text-sm dark:border-red-900/40 dark:bg-red-950/30 dark:text-red-200">
          {error}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className="relative flex flex-1 flex-col items-center px-6 py-10 lg:py-12">
          <div className="mb-10 flex items-center gap-2.5 self-start lg:absolute lg:top-12 lg:left-18 lg:mb-0">
            <img alt="" className="size-6.5" src={markLogoSrc(resolvedTheme)} />
            <span className="type-brand">Nakama</span>
          </div>
          <main className="my-auto w-full max-w-xl">{children}</main>
        </div>
      </div>
    </div>
  );
}
