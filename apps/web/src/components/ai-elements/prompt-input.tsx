"use client";

import {
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@nakama/ui/input-group";
import { Spinner } from "@nakama/ui/spinner";
import { cn } from "@nakama/ui/utils";
import { ArrowTurnDownIcon, Cancel01Icon, SquareIcon } from "hugeicons-react";
import type {
  ChangeEvent,
  ClipboardEventHandler,
  ComponentProps,
  FormEvent,
  FormEventHandler,
  HTMLAttributes,
  KeyboardEventHandler,
  PropsWithChildren,
  RefObject,
} from "react";
import {
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type AttachmentsContext,
  LocalAttachmentsContext,
  PromptInputController,
  type PromptInputControllerProps,
  ProviderAttachmentsContext,
  useOptionalPromptInputController,
  useOptionalProviderAttachments,
} from "@/components/ai-elements/prompt-input-context";
import { PromptInputForm } from "@/components/ai-elements/prompt-input-form";
import { usePromptInputFileState } from "@/components/ai-elements/use-prompt-input-file-state";
import type { ChatStatus, FileUIPart } from "@/lib/ai-ui-types";
import { createClientId } from "@/lib/client-id";
import {
  countWords,
  createPastedTextFile,
  normalizePastedText,
} from "@/lib/pasted-text";
import { readFileAsDataUrl } from "@/lib/read-file-as-data-url";

const convertBlobUrlToDataUrl = async (url: string): Promise<string | null> => {
  try {
    const response = await fetch(url);

    if (!response.ok) {
      return null;
    }

    const blob = await response.blob();

    // FileReader uses a callback API, so wrapping in a Promise is required.
    return new Promise((resolve) => {
      const reader = new FileReader();
      // SAFETY: readAsDataURL returns a string result for Blob input.
      reader.onloadend = () => resolve(reader.result as string);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
};

export type {
  AttachmentsContext,
  PromptInputControllerProps,
} from "@/components/ai-elements/prompt-input-context";

export { usePromptInputController } from "@/components/ai-elements/prompt-input-context";

export type PromptInputProviderProps = PropsWithChildren<{
  initialInput?: string;
  /** A new value starts over from `initialInput` and keeps the children mounted. */
  resetKey?: string;
}>;

/**
 * Optional global provider that lifts PromptInput state outside of PromptInput.
 * If you don't use it, PromptInput stays fully self-managed.
 */
export const PromptInputProvider = ({
  initialInput: initialTextInput = "",
  resetKey,
  children,
}: PromptInputProviderProps) => {
  // ----- textInput state
  const [textInput, setTextInput] = useState(initialTextInput);

  // ----- attachments state (global when wrapped)
  const [attachmentFiles, setAttachmentFiles] = useState<
    (FileUIPart & { id: string })[]
  >([]);

  const [appliedResetKey, setAppliedResetKey] = useState(resetKey);

  if (appliedResetKey !== resetKey) {
    setAppliedResetKey(resetKey);
    setTextInput(initialTextInput);
    setAttachmentFiles([]);
  }

  // A dictation, file read or submit can end after the reset. Its setters
  // belong to the old key, so they must not write to the new input.
  const resetKeyRef = useRef(resetKey);

  useLayoutEffect(() => {
    resetKeyRef.current = resetKey;
  }, [resetKey]);

  const setInput = useCallback(
    (value: string) => {
      if (resetKeyRef.current === resetKey) {
        setTextInput(value);
      }
    },
    [resetKey]
  );

  const clearInput = useCallback(() => setInput(""), [setInput]);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const openRef = useRef<() => void>(() => {});

  const updateFiles = useCallback(
    (
      update: (
        current: (FileUIPart & { id: string })[]
      ) => (FileUIPart & { id: string })[]
    ) => {
      if (resetKeyRef.current === resetKey) {
        setAttachmentFiles(update);
      }
    },
    [resetKey]
  );

  const add = useCallback(
    (files: File[] | FileList) => {
      const incoming = [...files];

      if (incoming.length === 0) {
        return;
      }

      void (async () => {
        const nextAttachments = await Promise.all(
          incoming.map(async (file) => ({
            filename: file.name,
            id: createClientId(),
            mediaType: file.type,
            type: "file" as const,
            url: await readFileAsDataUrl(file),
          }))
        );

        updateFiles((prev) => [...prev, ...nextAttachments]);
      })();
    },
    [updateFiles]
  );

  const remove = useCallback(
    (id: string) => updateFiles((prev) => prev.filter((f) => f.id !== id)),
    [updateFiles]
  );

  const clear = useCallback(() => updateFiles(() => []), [updateFiles]);

  const openFileDialog = useCallback(() => {
    openRef.current?.();
  }, []);

  const attachments = useMemo<AttachmentsContext>(
    () => ({
      add,
      clear,
      fileInputRef,
      files: attachmentFiles,
      openFileDialog,
      remove,
    }),
    [attachmentFiles, add, remove, clear, openFileDialog]
  );

  const __registerFileInput = useCallback(
    (ref: RefObject<HTMLInputElement | null>, open: () => void) => {
      fileInputRef.current = ref.current;
      openRef.current = open;
    },
    []
  );

  const controller = useMemo<PromptInputControllerProps>(
    () => ({
      __registerFileInput,
      attachments,
      textInput: {
        clear: clearInput,
        setInput,
        value: textInput,
      },
    }),
    [textInput, setInput, clearInput, attachments, __registerFileInput]
  );

  return (
    <PromptInputController.Provider value={controller}>
      <ProviderAttachmentsContext.Provider value={attachments}>
        {children}
      </ProviderAttachmentsContext.Provider>
    </PromptInputController.Provider>
  );
};

// ============================================================================
// Component Context & Hooks
// ============================================================================

export const usePromptInputAttachments = () => {
  // Prefer local context (inside PromptInput) as it has validation, fall back to provider
  const provider = useOptionalProviderAttachments();
  const local = useContext(LocalAttachmentsContext);
  const context = local ?? provider;

  if (!context) {
    throw new Error(
      "usePromptInputAttachments must be used within a PromptInput or PromptInputProvider"
    );
  }

  return context;
};

interface PromptInputMessage {
  files: FileUIPart[];
  text: string;
}

export type PromptInputProps = Omit<
  HTMLAttributes<HTMLFormElement>,
  "onSubmit" | "onError"
> & {
  // e.g., "image/*" or leave undefined for any
  accept?: string;
  multiple?: boolean;
  // When true, accepts drops anywhere on document. Default false (opt-in).
  globalDrop?: boolean;
  // Render a hidden input with given name and keep it in sync for native form posts. Default false.
  syncHiddenInput?: boolean;
  // Minimal constraints
  maxFiles?: number;
  // bytes
  maxFileSize?: number;
  prepareFiles?: (files: File[]) => File[] | Promise<File[]>;
  inputGroupClassName?: string;
  /** Rainbow rim glow while the agent is streaming. */
  rimActive?: boolean;
  onError?: (err: {
    code: "max_files" | "max_file_size" | "accept";
    message: string;
  }) => void;
  onSubmit: (
    message: PromptInputMessage,
    event: FormEvent<HTMLFormElement>
  ) => void | Promise<void>;
};

export const PromptInput = ({
  className,
  accept,
  multiple,
  globalDrop,
  syncHiddenInput,
  maxFiles,
  maxFileSize,
  prepareFiles,
  inputGroupClassName,
  rimActive,
  onError,
  onSubmit,
  children,
  ...props
}: PromptInputProps) => {
  const {
    usingProvider,
    controller,
    files,
    inputRef,
    formRef,
    clearAttachments,
    handleChange,
    attachmentsCtx,
  } = usePromptInputFileState({
    accept,
    globalDrop,
    maxFileSize,
    maxFiles,
    onError,
    prepareFiles,
    syncHiddenInput,
  });

  const handleSubmit: FormEventHandler<HTMLFormElement> = useCallback(
    async (event) => {
      event.preventDefault();

      const form = event.currentTarget;

      const text = usingProvider
        ? controller!.textInput.value
        : (() => {
            const formData = new FormData(form);

            return String(formData.get("message") ?? "");
          })();

      if (!usingProvider) {
        form.reset();
      }

      try {
        const convertedFiles: FileUIPart[] = await Promise.all(
          files.map(async ({ id: _id, ...item }) => {
            if (item.url?.startsWith("blob:")) {
              const dataUrl = await convertBlobUrlToDataUrl(item.url);

              return {
                ...item,
                url: dataUrl ?? item.url,
              };
            }

            return item;
          })
        );

        const result = onSubmit({ files: convertedFiles, text }, event);

        if (result instanceof Promise) {
          try {
            await result;
            clearAttachments();

            if (usingProvider) {
              controller!.textInput.clear();
            }
          } catch {
            // Don't clear on error - user may want to retry
          }
        } else {
          clearAttachments();

          if (usingProvider) {
            controller!.textInput.clear();
          }
        }
      } catch {
        // Don't clear on error - user may want to retry
      }
    },
    [usingProvider, controller, files, onSubmit, clearAttachments]
  );

  return (
    <LocalAttachmentsContext.Provider value={attachmentsCtx}>
      <PromptInputForm
        accept={accept}
        className={className}
        formRef={formRef}
        inputGroupClassName={inputGroupClassName}
        inputRef={inputRef}
        multiple={multiple}
        onFileChange={handleChange}
        onSubmit={handleSubmit}
        rimActive={rimActive}
        {...props}
      >
        {children}
      </PromptInputForm>
    </LocalAttachmentsContext.Provider>
  );
};

export type PromptInputBodyProps = HTMLAttributes<HTMLDivElement>;

export const PromptInputBody = ({
  className,
  ...props
}: PromptInputBodyProps) => (
  <div className={cn("contents", className)} {...props} />
);

export type PromptInputTextareaProps = ComponentProps<
  typeof InputGroupTextarea
> & {
  longPasteWordThreshold?: number;
};

export const PromptInputTextarea = ({
  onChange,
  onKeyDown,
  className,
  placeholder = "What would you like to know?",
  longPasteWordThreshold,
  ...props
}: PromptInputTextareaProps) => {
  const controller = useOptionalPromptInputController();
  const attachments = usePromptInputAttachments();
  const isComposingRef = useRef(false);

  const handleKeyDown: KeyboardEventHandler<HTMLTextAreaElement> = useCallback(
    (e) => {
      // Call the external onKeyDown handler first
      onKeyDown?.(e);

      // If the external handler prevented default, don't run internal logic
      if (e.defaultPrevented) {
        return;
      }

      if (e.key === "Enter") {
        if (isComposingRef.current || e.nativeEvent.isComposing) {
          return;
        }

        if (e.shiftKey) {
          return;
        }

        e.preventDefault();

        // Check if the submit button is disabled before submitting
        const { form } = e.currentTarget;

        const candidate = form?.querySelector('button[type="submit"]');

        const submitButton =
          candidate instanceof HTMLButtonElement ? candidate : null;

        if (submitButton?.disabled) {
          return;
        }

        form?.requestSubmit();
      }

      // Remove last attachment when Backspace is pressed and textarea is empty
      if (
        e.key === "Backspace" &&
        e.currentTarget.value === "" &&
        attachments.files.length > 0
      ) {
        e.preventDefault();
        const lastAttachment = attachments.files.at(-1);

        if (lastAttachment) {
          attachments.remove(lastAttachment.id);
        }
      }
    },
    [onKeyDown, attachments]
  );

  const handlePaste: ClipboardEventHandler<HTMLTextAreaElement> = useCallback(
    (event) => {
      const items = event.clipboardData?.items;

      if (!items) {
        return;
      }

      const files: File[] = [];

      for (const item of items) {
        if (item.kind === "file") {
          const file = item.getAsFile();

          if (file) {
            files.push(file);
          }
        }
      }

      if (files.length > 0) {
        event.preventDefault();
        attachments.add(files);

        return;
      }

      if (longPasteWordThreshold != null) {
        const pastedText = event.clipboardData?.getData("text/plain") ?? "";
        const normalized = normalizePastedText(pastedText);

        if (countWords(normalized) > longPasteWordThreshold) {
          event.preventDefault();
          attachments.add([createPastedTextFile(normalized)]);
        }
      }
    },
    [attachments, longPasteWordThreshold]
  );

  const handleCompositionEnd = useCallback(() => {
    isComposingRef.current = false;
  }, []);

  const handleCompositionStart = useCallback(() => {
    isComposingRef.current = true;
  }, []);

  const controlledProps = controller
    ? {
        onChange: (e: ChangeEvent<HTMLTextAreaElement>) => {
          controller.textInput.setInput(e.currentTarget.value);
          onChange?.(e);
        },
        value: controller.textInput.value,
      }
    : {
        onChange,
      };

  return (
    <InputGroupTextarea
      className={cn("field-sizing-content max-h-48 min-h-16", className)}
      name="message"
      onCompositionEnd={handleCompositionEnd}
      onCompositionStart={handleCompositionStart}
      onKeyDown={handleKeyDown}
      onPaste={handlePaste}
      placeholder={placeholder}
      {...props}
      {...controlledProps}
    />
  );
};

export type PromptInputHeaderProps = Omit<
  ComponentProps<typeof InputGroupAddon>,
  "align"
>;

export const PromptInputHeader = ({
  className,
  ...props
}: PromptInputHeaderProps) => (
  <InputGroupAddon
    align="block-end"
    className={cn("order-first flex-wrap gap-1", className)}
    {...props}
  />
);

export type PromptInputFooterProps = Omit<
  ComponentProps<typeof InputGroupAddon>,
  "align"
>;

export const PromptInputFooter = ({
  className,
  ...props
}: PromptInputFooterProps) => (
  <InputGroupAddon
    align="block-end"
    className={cn("min-w-0 justify-between gap-1", className)}
    {...props}
  />
);

// Note: Actions that perform side-effects (like opening a file dialog)
// are provided in opt-in modules (e.g., prompt-input-attachments).

export type PromptInputSubmitProps = ComponentProps<typeof InputGroupButton> & {
  status?: ChatStatus;
  onStop?: () => void;
};

export const PromptInputSubmit = ({
  className,
  variant = "default",
  size = "icon-sm",
  status,
  onStop,
  onClick,
  children,
  ...props
}: PromptInputSubmitProps) => {
  const isGenerating = status === "submitted" || status === "streaming";

  let Icon = <ArrowTurnDownIcon className="size-4" />;

  if (status === "submitted") {
    Icon = <Spinner />;
  } else if (status === "streaming") {
    Icon = <SquareIcon className="size-4" />;
  } else if (status === "error") {
    Icon = <Cancel01Icon className="size-4" />;
  }

  const handleClick = useCallback<
    NonNullable<ComponentProps<typeof InputGroupButton>["onClick"]>
  >(
    (e) => {
      if (isGenerating && onStop) {
        e.preventDefault();
        onStop();

        return;
      }

      onClick?.(e);
    },
    [isGenerating, onStop, onClick]
  );

  return (
    <InputGroupButton
      aria-label={isGenerating ? "Stop" : "Submit"}
      className={cn(className)}
      onClick={handleClick}
      size={size}
      type={isGenerating && onStop ? "button" : "submit"}
      variant={variant}
      {...props}
    >
      {children ?? Icon}
    </InputGroupButton>
  );
};
