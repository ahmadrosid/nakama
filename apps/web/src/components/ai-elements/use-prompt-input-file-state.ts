import type { ChangeEventHandler, RefObject } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AttachmentsContext,
  PromptInputControllerProps,
} from "@/components/ai-elements/prompt-input-context";
import { useOptionalPromptInputController } from "@/components/ai-elements/prompt-input-context";
import type { FileUIPart } from "@/lib/ai-ui-types";
import { fileMatchesAccept } from "@/lib/chat-images";
import { createClientId } from "@/lib/client-id";

type FileErrorCode = "max_files" | "max_file_size" | "accept";

export type UsePromptInputFileStateOptions = {
  accept?: string;
  globalDrop?: boolean;
  syncHiddenInput?: boolean;
  maxFiles?: number;
  maxFileSize?: number;
  prepareFiles?: (files: File[]) => File[] | Promise<File[]>;
  onError?: (err: { code: FileErrorCode; message: string }) => void;
};

export type UsePromptInputFileStateResult = {
  usingProvider: boolean;
  controller: PromptInputControllerProps | null;
  files: (FileUIPart & { id: string })[];
  inputRef: RefObject<HTMLInputElement | null>;
  formRef: RefObject<HTMLFormElement | null>;
  add: (fileList: File[] | FileList) => void;
  remove: (id: string) => void;
  clearAttachments: () => void;
  clear: () => void;
  openFileDialog: () => void;
  handleChange: ChangeEventHandler<HTMLInputElement>;
  attachmentsCtx: AttachmentsContext;
};

/**
 * Runs the selected files through `prepareFiles`, the accept filter, the size
 * limit and the file cap. Returns null when nothing may be added.
 */
async function admitFiles({
  fileList,
  prepareFiles,
  matchesAccept,
  maxFileSize,
  maxFiles,
  currentCount,
  onError,
}: Pick<
  UsePromptInputFileStateOptions,
  "prepareFiles" | "maxFileSize" | "maxFiles" | "onError"
> & {
  fileList: File[] | FileList;
  matchesAccept: (f: File) => boolean;
  currentCount: () => number;
}): Promise<File[] | null> {
  let incoming = [...fileList];

  if (prepareFiles) {
    try {
      incoming = await prepareFiles(incoming);
    } catch (error) {
      onError?.({
        code: "max_file_size",
        message:
          error instanceof Error
            ? error.message
            : "Could not process the selected files.",
      });

      return null;
    }
  }

  const accepted = incoming.filter((f) => matchesAccept(f));

  if (incoming.length && accepted.length === 0) {
    onError?.({
      code: "accept",
      message: "No files match the accepted types.",
    });

    return null;
  }

  const withinSize = (f: File) => (maxFileSize ? f.size <= maxFileSize : true);

  const sized = accepted.filter(withinSize);

  if (accepted.length > 0 && sized.length === 0) {
    onError?.({
      code: "max_file_size",
      message: "All files exceed the maximum size.",
    });

    return null;
  }

  const remainingCapacity =
    maxFiles === undefined ? undefined : Math.max(0, maxFiles - currentCount());

  const capped =
    remainingCapacity === undefined ? sized : sized.slice(0, remainingCapacity);

  if (remainingCapacity !== undefined && sized.length > remainingCapacity) {
    onError?.({
      code: "max_files",
      message: "Too many files. Some were not added.",
    });
  }

  return capped;
}

/** Lets files be dropped on `target`; returns the cleanup. */
function listenForFileDrops(
  target: GlobalEventHandlers,
  add: (fileList: FileList) => void
) {
  const onDragOver = (e: DragEvent) => {
    if (e.dataTransfer?.types?.includes("Files")) {
      e.preventDefault();
    }
  };

  const onDrop = (e: DragEvent) => {
    if (e.dataTransfer?.types?.includes("Files")) {
      e.preventDefault();
    }

    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      add(e.dataTransfer.files);
    }
  };

  target.addEventListener("dragover", onDragOver);
  target.addEventListener("drop", onDrop);

  return () => {
    target.removeEventListener("dragover", onDragOver);
    target.removeEventListener("drop", onDrop);
  };
}

export function usePromptInputFileState({
  accept,
  globalDrop,
  syncHiddenInput,
  maxFiles,
  maxFileSize,
  prepareFiles,
  onError,
}: UsePromptInputFileStateOptions): UsePromptInputFileStateResult {
  const controller = useOptionalPromptInputController();
  const usingProvider = !!controller;

  const inputRef = useRef<HTMLInputElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);

  const [items, setItems] = useState<(FileUIPart & { id: string })[]>([]);
  const files = usingProvider ? controller.attachments.files : items;

  const filesRef = useRef(files);

  useEffect(() => {
    filesRef.current = files;
  }, [files]);

  const openFileDialogLocal = useCallback(() => {
    inputRef.current?.click();
  }, []);

  const matchesAccept = useCallback(
    (f: File) => fileMatchesAccept(f, accept),
    [accept]
  );

  const addLocal = useCallback(
    (fileList: File[] | FileList) => {
      void (async () => {
        const capped = await admitFiles({
          currentCount: () => filesRef.current.length,
          fileList,
          matchesAccept,
          maxFileSize,
          maxFiles,
          onError,
          prepareFiles,
        });

        if (!capped) {
          return;
        }

        setItems((prev) => {
          const next: (FileUIPart & { id: string })[] = [];

          for (const file of capped) {
            next.push({
              filename: file.name,
              id: createClientId(),
              mediaType: file.type,
              type: "file",
              url: URL.createObjectURL(file),
            });
          }

          return [...prev, ...next];
        });
      })();
    },
    [matchesAccept, maxFiles, maxFileSize, onError, prepareFiles]
  );

  const removeLocal = useCallback(
    (id: string) =>
      setItems((prev) => {
        const found = prev.find((file) => file.id === id);

        if (found?.url) {
          URL.revokeObjectURL(found.url);
        }

        return prev.filter((file) => file.id !== id);
      }),
    []
  );

  const addWithProviderValidation = useCallback(
    (fileList: File[] | FileList) => {
      void (async () => {
        const capped = await admitFiles({
          currentCount: () => files.length,
          fileList,
          matchesAccept,
          maxFileSize,
          maxFiles,
          onError,
          prepareFiles,
        });

        if (capped && capped.length > 0) {
          controller?.attachments.add(capped);
        }
      })();
    },
    [
      matchesAccept,
      maxFileSize,
      maxFiles,
      onError,
      prepareFiles,
      files.length,
      controller,
    ]
  );

  const clearAttachments = useCallback(
    () =>
      usingProvider
        ? controller?.attachments.clear()
        : setItems((prev) => {
            for (const file of prev) {
              if (file.url) {
                URL.revokeObjectURL(file.url);
              }
            }

            return [];
          }),
    [usingProvider, controller]
  );

  const add = usingProvider ? addWithProviderValidation : addLocal;
  const remove = usingProvider ? controller.attachments.remove : removeLocal;

  const openFileDialog = usingProvider
    ? controller.attachments.openFileDialog
    : openFileDialogLocal;

  const clear = useCallback(() => {
    clearAttachments();
  }, [clearAttachments]);

  useEffect(() => {
    if (!usingProvider) {
      return;
    }

    controller.__registerFileInput(inputRef, () => inputRef.current?.click());
  }, [usingProvider, controller]);

  useEffect(() => {
    if (syncHiddenInput && inputRef.current && files.length === 0) {
      inputRef.current.value = "";
    }
  }, [files, syncHiddenInput]);

  useEffect(() => {
    const form = formRef.current;

    if (!form) {
      return;
    }

    if (globalDrop) {
      return;
    }

    return listenForFileDrops(form, add);
  }, [add, globalDrop]);

  useEffect(() => {
    if (!globalDrop) {
      return;
    }

    return listenForFileDrops(document, add);
  }, [add, globalDrop]);

  useEffect(
    () => () => {
      if (!usingProvider) {
        for (const f of filesRef.current) {
          if (f.url) {
            URL.revokeObjectURL(f.url);
          }
        }
      }
    },
    [usingProvider]
  );

  const handleChange: ChangeEventHandler<HTMLInputElement> = useCallback(
    (event) => {
      if (event.currentTarget.files) {
        add(event.currentTarget.files);
      }

      event.currentTarget.value = "";
    },
    [add]
  );

  const attachmentsCtx = useMemo<AttachmentsContext>(
    () => ({
      add,
      clear: clearAttachments,
      fileInputRef: inputRef,
      files: files.map((item) => ({ ...item, id: item.id })),
      openFileDialog,
      remove,
    }),
    [files, add, remove, clearAttachments, openFileDialog]
  );

  return {
    add,
    attachmentsCtx,
    clear,
    clearAttachments,
    controller,
    files,
    formRef,
    handleChange,
    inputRef,
    openFileDialog,
    remove,
    usingProvider,
  };
}
