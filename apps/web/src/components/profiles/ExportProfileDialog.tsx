import { Button } from "@nakama/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@nakama/ui/dialog";
import { toast } from "@nakama/ui/toast";
import { CloudUploadIcon } from "hugeicons-react";
import { PendingIcon } from "@/components/data-portability/DataImportPreview";
import { useExportProfilePackMutation } from "@/hooks/use-profile-pack";
import { client, formatError } from "@/lib/client";

/** Trigger a browser download for an in-memory archive. */
function downloadArchive(filename: string, data: ArrayBuffer): void {
  const url = URL.createObjectURL(
    new Blob([data], { type: "application/zip" })
  );

  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function ExportProfileDialog({
  profileId,
  profileName,
  onOpenChange,
  open,
}: {
  profileId: string;
  profileName: string;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const exportMutation = useExportProfilePackMutation();

  async function handleExport() {
    try {
      const result = await exportMutation.mutateAsync({ profileId });
      downloadArchive(result.filename, result.data);
      onOpenChange(false);
      toast("Profile pack ready.");
    } catch (err) {
      toast(formatError(err));
    }
  }

  // The marketplace pack leaves out memory, the knowledge base and custom tools. The person
  // uploads the downloaded file on the submit page, which opens beside it.
  async function handlePublish() {
    // Opened before the first await, or the browser blocks it as a popup.
    const submitPage = window.open("about:blank", "_blank");

    try {
      const [result, info] = await Promise.all([
        exportMutation.mutateAsync({ forMarketplace: true, profileId }),
        client.getMarketplaceInfo(),
      ]);

      downloadArchive(result.filename, result.data);
      onOpenChange(false);

      if (submitPage) {
        submitPage.opener = null;
        submitPage.location.replace(info.submitUrl);
        toast("Pack downloaded. Upload it on the page that opened.");
      } else {
        toast(`Pack downloaded. Upload it at ${info.submitUrl}`);
      }
    } catch (err) {
      submitPage?.close();
      toast(formatError(err));
    }
  }

  return (
    <Dialog
      onOpenChange={(nextOpen) => {
        if (!exportMutation.isPending) {
          onOpenChange(nextOpen);
        }
      }}
      open={open}
    >
      <DialogContent className="gap-6 p-6 sm:max-w-md">
        <DialogHeader className="gap-3">
          <DialogTitle>Export profile?</DialogTitle>
          <DialogDescription>
            This downloads a profile pack for {profileName}. To share it with
            other Nakama users, publish it to the marketplace: that pack leaves
            out memory, knowledge base files and custom tools. Its instructions,
            examples and skills become public after review.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-3 border-t-0 bg-transparent p-0 pt-2 pb-2 sm:justify-end">
          <Button
            disabled={exportMutation.isPending}
            onClick={() => onOpenChange(false)}
            type="button"
            variant="outline"
          >
            Cancel
          </Button>
          <Button
            disabled={exportMutation.isPending}
            onClick={() => void handlePublish()}
            type="button"
            variant="outline"
          >
            Publish to marketplace
          </Button>
          <Button
            disabled={exportMutation.isPending}
            onClick={() => void handleExport()}
            type="button"
          >
            <PendingIcon
              idle={CloudUploadIcon}
              pending={exportMutation.isPending}
            />
            Export
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
