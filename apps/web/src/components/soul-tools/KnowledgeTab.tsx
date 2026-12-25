import { NakamaApiError } from "@nakama/core/api-error";
import type {
  ImportKnowledgeBaseZipResponse,
  KnowledgeBaseDocument,
} from "@nakama/core/contract";
import { MAX_KNOWLEDGE_ZIP_BYTES } from "@nakama/core/message-content";
import { Button } from "@nakama/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@nakama/ui/dialog";
import { Spinner } from "@nakama/ui/spinner";
import { useEffect, useRef, useState } from "react";
import {
  KnowledgeTabPanel,
  KnowledgeZipImportResult,
} from "@/components/soul-tools/knowledge-tab-panel";
import {
  type KnowledgeScope,
  knowledgeRows,
} from "@/components/soul-tools/knowledge-tab-panel.shared";
import { useAuth } from "@/context/use-auth";
import { useProfilesQuery } from "@/hooks/use-app-queries";
import {
  useAttachSharedKnowledgeBaseDocumentMutation,
  useDeleteKnowledgeBaseDocumentMutation,
  useDetachSharedKnowledgeBaseDocumentMutation,
  useImportKnowledgeBaseZipMutation,
  useKnowledgeBaseQuery,
  useOrganizationKnowledgeBaseQuery,
  useUploadKnowledgeBaseDocumentMutation,
} from "@/hooks/use-resource-mutations";
import { formatError } from "@/lib/client";
import {
  fileToDocumentAttachment,
  fileToZipBase64,
  isKnowledgeBaseFile,
  isKnowledgeBaseZipFile,
} from "@/lib/knowledge-base-files";

type DuplicateDecision = "skip" | "replace";

type DuplicatePrompt = {
  filename: string;
  resolve: (decision: DuplicateDecision) => void;
};

export function KnowledgeTab({ profileId }: { profileId: string | null }) {
  const { activeOrg } = useAuth();
  const { data: profiles = [], error: profilesError } = useProfilesQuery();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const {
    data: knowledgeBase = null,
    isLoading: knowledgeLoading,
    error: knowledgeError,
  } = useKnowledgeBaseQuery(profileId);

  const {
    data: organizationKnowledgeBase = null,
    error: organizationKnowledgeError,
  } = useOrganizationKnowledgeBaseQuery(activeOrg?.id ?? null);

  const [scope, setScope] = useState<KnowledgeScope>("all");
  const [search, setSearch] = useState("");

  const uploadMutation = useUploadKnowledgeBaseDocumentMutation();
  const importZipMutation = useImportKnowledgeBaseZipMutation();
  const attachSharedMutation = useAttachSharedKnowledgeBaseDocumentMutation();
  const deleteMutation = useDeleteKnowledgeBaseDocumentMutation();
  const detachSharedMutation = useDetachSharedKnowledgeBaseDocumentMutation();
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  const [importResult, setImportResult] =
    useState<ImportKnowledgeBaseZipResponse | null>(null);

  const [deleteTarget, setDeleteTarget] =
    useState<KnowledgeBaseDocument | null>(null);

  const [duplicatePrompt, setDuplicatePrompt] =
    useState<DuplicatePrompt | null>(null);

  const selectedProfile =
    profiles.find((profile) => profile.id === profileId) ?? null;

  const documents = knowledgeBase?.documents ?? [];

  const rows = knowledgeRows(
    documents,
    organizationKnowledgeBase?.documents ?? []
  );

  const loading = knowledgeLoading && !knowledgeBase;

  const uploadPending = [
    uploading,
    uploadMutation.isPending,
    importZipMutation.isPending,
  ].some(Boolean);

  const busy = [
    uploadPending,
    attachSharedMutation.isPending,
    deleteMutation.isPending,
    detachSharedMutation.isPending,
    duplicatePrompt !== null,
  ].some(Boolean);

  useEffect(() => {
    const queryError =
      profilesError ?? knowledgeError ?? organizationKnowledgeError;

    if (queryError) {
      setError(formatError(queryError));
    }
  }, [profilesError, knowledgeError, organizationKnowledgeError]);

  function askDuplicateDecision(filename: string): Promise<DuplicateDecision> {
    return new Promise((resolve) => {
      setDuplicatePrompt({ filename, resolve });
    });
  }

  function resolveDuplicateDecision(decision: DuplicateDecision) {
    duplicatePrompt?.resolve(decision);
    setDuplicatePrompt(null);
  }

  async function handleZipUpload(file: File, currentProfileId: string) {
    if (file.size > MAX_KNOWLEDGE_ZIP_BYTES) {
      setError(`${file.name} exceeds the 20 MB ZIP limit.`);

      return false;
    }

    try {
      const zipBase64 = await fileToZipBase64(file);

      const result = await importZipMutation.mutateAsync({
        profileId: currentProfileId,
        zipBase64,
      });

      setImportResult(result);

      return true;
    } catch (err) {
      setError(formatError(err));

      return false;
    }
  }

  async function handleDocumentUpload(file: File, currentProfileId: string) {
    if (!isKnowledgeBaseFile(file)) {
      setError(`Unsupported file type: ${file.name}.`);

      return true;
    }

    const document = await fileToDocumentAttachment(file);

    if (!document) {
      setError(`Failed to read file: ${file.name}`);

      return true;
    }

    try {
      await uploadMutation.mutateAsync({
        document,
        profileId: currentProfileId,
      });

      return true;
    } catch (err) {
      if (!(err instanceof NakamaApiError && err.status === 409)) {
        setError(formatError(err));

        return false;
      }
    }

    if ((await askDuplicateDecision(file.name)) === "skip") {
      return true;
    }

    try {
      await uploadMutation.mutateAsync({
        document,
        onDuplicate: "replace",
        profileId: currentProfileId,
      });

      return true;
    } catch (err) {
      setError(formatError(err));

      return false;
    }
  }

  async function handleUpload(files: FileList | null) {
    if (!(profileId && files?.length)) {
      return;
    }

    setError(null);
    setImportResult(null);
    setUploading(true);

    try {
      if (Array.from(files).filter(isKnowledgeBaseZipFile).length > 1) {
        setError("Select one ZIP at a time.");

        return;
      }

      for (const file of Array.from(files)) {
        const shouldContinue = isKnowledgeBaseZipFile(file)
          ? await handleZipUpload(file, profileId)
          : await handleDocumentUpload(file, profileId);

        if (!shouldContinue) {
          break;
        }
      }
    } finally {
      setUploading(false);

      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  }

  async function handleAttachSharedDocument(documentId: string) {
    if (!profileId) {
      return;
    }

    setError(null);

    try {
      await attachSharedMutation.mutateAsync({ documentId, profileId });
    } catch (err) {
      setError(formatError(err));
    }
  }

  async function handleDelete() {
    if (!(profileId && deleteTarget)) {
      return;
    }

    setError(null);

    try {
      if (deleteTarget.scope === "organization") {
        await detachSharedMutation.mutateAsync({
          documentId: deleteTarget.id,
          profileId,
        });
      } else {
        await deleteMutation.mutateAsync({
          documentId: deleteTarget.id,
          profileId,
        });
      }

      setDeleteTarget(null);
    } catch (err) {
      setError(formatError(err));
    }
  }

  if (!profileId) {
    return (
      <p className="p-5 text-muted-foreground text-sm">
        Select a profile to manage knowledge base documents.
      </p>
    );
  }

  if (loading && !knowledgeBase) {
    return (
      <div className="flex min-h-48 flex-1 flex-col items-center justify-center gap-3 text-muted-foreground text-sm">
        <Spinner className="size-5" />
        Loading knowledge base…
      </div>
    );
  }

  return (
    <>
      <KnowledgeTabPanel
        busy={busy}
        fileInputRef={fileInputRef}
        notices={<KnowledgeNotices error={error} importResult={importResult} />}
        onAttach={(documentId) => void handleAttachSharedDocument(documentId)}
        onRemove={setDeleteTarget}
        onScopeChange={setScope}
        onSearchChange={setSearch}
        onUpload={(files) => void handleUpload(files)}
        profileId={profileId}
        rows={rows}
        scope={scope}
        search={search}
        uploadPending={uploadPending}
      />

      <DeleteKnowledgeDocumentDialog
        busy={deleteMutation.isPending || detachSharedMutation.isPending}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void handleDelete()}
        profileName={selectedProfile?.name ?? "this profile"}
        target={deleteTarget}
      />

      <DuplicateKnowledgeDocumentDialog
        onDecision={resolveDuplicateDecision}
        prompt={duplicatePrompt}
      />
    </>
  );
}

function KnowledgeNotices({
  error,
  importResult,
}: {
  error: string | null;
  importResult: ImportKnowledgeBaseZipResponse | null;
}) {
  if (!(error || importResult)) {
    return null;
  }

  return (
    <div className="space-y-3 border-border border-b px-5 py-3">
      {error ? (
        <p
          className="rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-destructive text-sm"
          role="alert"
        >
          {error}
        </p>
      ) : null}
      {importResult ? <KnowledgeZipImportResult result={importResult} /> : null}
    </div>
  );
}

function DuplicateKnowledgeDocumentDialog({
  onDecision,
  prompt,
}: {
  onDecision: (decision: DuplicateDecision) => void;
  prompt: DuplicatePrompt | null;
}) {
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open && prompt) {
          onDecision("skip");
        }
      }}
      open={prompt !== null}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Duplicate document</DialogTitle>
          <DialogDescription>
            {prompt?.filename} is already in this knowledge base.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            onClick={() => onDecision("skip")}
            type="button"
            variant="outline"
          >
            Skip
          </Button>
          <Button onClick={() => onDecision("replace")} type="button">
            Replace
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeleteKnowledgeDocumentDialog({
  busy,
  onClose,
  onConfirm,
  profileName,
  target,
}: {
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
  profileName: string;
  target: KnowledgeBaseDocument | null;
}) {
  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open={target !== null}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {target?.scope === "organization"
              ? "Detach shared document"
              : "Delete document"}
          </DialogTitle>
          <DialogDescription>
            {target?.scope === "organization"
              ? `Detach ${target.filename} from ${profileName}? The organization document will remain available to other profiles.`
              : `Remove ${target?.filename} from ${profileName}?`}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button onClick={() => onClose()} type="button" variant="outline">
            Cancel
          </Button>
          <Button
            disabled={busy}
            onClick={onConfirm}
            type="button"
            variant="destructive"
          >
            {busy ? <Spinner className="size-4" /> : null}
            {target?.scope === "organization" ? "Detach" : "Delete"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
