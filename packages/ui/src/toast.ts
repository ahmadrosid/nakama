import { useSyncExternalStore } from "react";

type ToastAction = { label: string; onClick: () => void };

type Toast = {
  action?: ToastAction;
  id: number;
  kind: "success" | "error";
  message: string;
};

let toasts: Toast[] = [];

let nextId = 0;

const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) {
    listener();
  }
}

function dismiss(id: number) {
  toasts = toasts.filter((t) => t.id !== id);
  notify();
}

/** An action, such as Undo, closes the toast when pressed. */
export function toast(
  message: string,
  durationMs = 4000,
  action?: ToastAction,
  kind: Toast["kind"] = "success"
) {
  const item: Toast = {
    action: action && {
      label: action.label,
      onClick: () => {
        dismiss(item.id);
        action.onClick();
      },
    },
    id: ++nextId,
    kind,
    message,
  };

  toasts = [...toasts, item];
  notify();
  setTimeout(() => dismiss(item.id), durationMs);
}

export function toastError(message: string) {
  toast(message, undefined, undefined, "error");
}

export function useToasts() {
  return useSyncExternalStore(
    (onStoreChange) => {
      listeners.add(onStoreChange);

      return () => listeners.delete(onStoreChange);
    },
    () => toasts,
    () => toasts
  );
}
