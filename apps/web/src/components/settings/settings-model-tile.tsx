import { type ReactNode, useEffect, useState } from "react";

type SettingsModelTileProps = {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
};

export function SettingsModelTile({
  title,
  children,
  footer,
}: SettingsModelTileProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <div className="min-w-0 space-y-0.5">
        <p className="text-foreground text-sm">{title}</p>
        {footer}
      </div>
      <div className="w-full min-w-0 sm:w-[25rem]">{children}</div>
    </div>
  );
}

/** A "Saved" note that clears itself after a moment. */
export function useSavedHint<T = string>() {
  const [savedHint, setSavedHint] = useState<T | null>(null);

  useEffect(() => {
    if (!savedHint) {
      return;
    }

    const timeout = window.setTimeout(() => setSavedHint(null), 2500);

    return () => window.clearTimeout(timeout);
  }, [savedHint]);

  return [savedHint, setSavedHint] as const;
}

/** The saved note and the save error under a settings tile title. */
export function SettingsSaveStatus({
  formError,
  savedHint,
}: {
  formError: string | null;
  savedHint: string | null;
}) {
  return savedHint || formError ? (
    <>
      {savedHint ? (
        <p
          className="text-emerald-700 text-xs dark:text-emerald-300"
          role="status"
        >
          {savedHint}
        </p>
      ) : null}
      {formError ? (
        <p className="text-destructive text-xs" role="alert">
          {formError}
        </p>
      ) : null}
    </>
  ) : null;
}
