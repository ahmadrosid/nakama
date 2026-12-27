// SPDX-License-Identifier: Elastic-2.0
import { Button } from "@nakama/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@nakama/ui/dialog";
import { Input } from "@nakama/ui/input";
import { LockIcon } from "hugeicons-react";
import { type FormEvent, useState } from "react";
import { useAuth } from "@/context/use-auth";
import { useSaveLicense } from "@/hooks/use-org-members";
import { formatError } from "@/lib/client";

const GET_LICENSE_URL = `mailto:contact@withnakama.com?subject=${encodeURIComponent("Nakama Enterprise license")}`;

/** Shown on an install without a license, in place of New role. */
export function LicenseRow() {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-border border-b px-4 py-3">
      <p className="flex items-center gap-2 font-medium text-foreground text-sm">
        <LockIcon
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground"
        />
        Custom roles need an Enterprise license
      </p>
      <div className="flex gap-2">
        {user?.isPlatformAdmin ? (
          <Button
            onClick={() => setOpen(true)}
            size="sm"
            type="button"
            variant="outline"
          >
            Enter key
          </Button>
        ) : null}
        <Button
          nativeButton={false}
          render={<a href={GET_LICENSE_URL}>Get a license</a>}
          role="link"
          size="sm"
        />
      </div>
      {open ? <LicenseDialog onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

function LicenseDialog({ onClose }: { onClose: () => void }) {
  const save = useSaveLicense();
  const [key, setKey] = useState("");

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    save.mutate(key.trim(), { onSuccess: onClose });
  }

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!(open || save.isPending)) {
          onClose();
        }
      }}
      open
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Enter license key</DialogTitle>
        </DialogHeader>
        <form className="space-y-4" onSubmit={handleSubmit}>
          <Input
            aria-label="License key"
            autoComplete="off"
            className="h-10 rounded-xl"
            onChange={(event) => setKey(event.target.value)}
            required
            spellCheck={false}
            value={key}
          />
          {save.error ? (
            <p className="text-destructive text-sm" role="alert">
              {formatError(save.error)}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              disabled={save.isPending}
              onClick={onClose}
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            <Button disabled={save.isPending || !key.trim()} type="submit">
              {save.isPending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
