import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Button } from "@nakama/ui/button";
import { DialogOverlay, DialogTitle } from "@nakama/ui/dialog";
import { cn } from "@nakama/ui/utils";
import { Menu01Icon } from "hugeicons-react";
import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { CodeModeSidebar } from "@/components/CodeModeSidebar";
import { ProfileRail } from "@/components/ProfileRail";
import { useAppMode } from "@/lib/code-mode";

/**
 * Phone-sized navigation. The rail and sidebar cost a fixed 296px, which is
 * most of a phone screen, so below `sm` they open from this button instead. In
 * agent mode the page slides aside for the agent list (`mobile-nav-popup` in
 * index.css). The Code mode sidebar slides over the page.
 */
export function MobileNavDrawer({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const { mode } = useAppMode();
  const location = useLocation();

  // Any navigation dismisses the drawer, including ones triggered from menus
  // and popovers inside it. The key also changes on a link to the open page.
  useEffect(() => {
    setOpen(false);
  }, [location.key]);

  // The trigger disappears at sm, but an open drawer would stay mounted over
  // the desktop sidebar after a rotation or a window resize.
  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 640px)");

    const closeAboveSm = () => {
      if (desktop.matches) {
        setOpen(false);
      }
    };

    closeAboveSm();
    desktop.addEventListener("change", closeAboveSm);

    return () => desktop.removeEventListener("change", closeAboveSm);
  }, []);

  const code = mode === "code";

  return (
    <DialogPrimitive.Root onOpenChange={setOpen} open={open}>
      <DialogPrimitive.Trigger
        render={
          <Button
            aria-label="Open navigation"
            className={cn("size-12 shrink-0 rounded-full", className)}
            type="button"
            variant="outline"
          />
        }
      >
        <Menu01Icon
          aria-hidden="true"
          className="size-5.5"
          strokeWidth={1.75}
        />
      </DialogPrimitive.Trigger>

      <DialogPrimitive.Portal>
        <DialogOverlay
          className={
            code
              ? "bg-black/40"
              : "bg-transparent supports-backdrop-filter:backdrop-filter-none"
          }
        />
        <DialogPrimitive.Popup
          className={cn(
            "fixed inset-y-0 left-0 z-50 [html[data-desktop]_&]:top-10 flex pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left)] outline-none",
            code
              ? "data-open:slide-in-from-left data-closed:slide-out-to-left w-[18.5rem] max-w-[85vw] bg-background transition-transform duration-150 data-closed:animate-out data-open:animate-in"
              : "mobile-nav-popup"
          )}
          data-slot="mobile-nav-drawer"
        >
          <DialogTitle className="sr-only">Navigation</DialogTitle>
          {code ? (
            <CodeModeSidebar variant="drawer" />
          ) : (
            <ProfileRail onNavigate={() => setOpen(false)} variant="drawer" />
          )}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
