import { create } from "zustand";

const STORAGE_KEY = "nakama-code-finished-sessions";

const MAX_SESSIONS = 200;

interface FinishedSessionsState {
  clear: (sessionId: string) => void;
  finish: (sessionId: string) => void;
  sessionIds: readonly string[];
}

function readSaved(): string[] {
  try {
    const saved: unknown = JSON.parse(
      localStorage.getItem(STORAGE_KEY) ?? "[]"
    );

    return Array.isArray(saved) ? saved.map(String) : [];
  } catch (error) {
    console.error("[code-mode] finished sessions not read", error);

    return [];
  }
}

function save(sessionIds: string[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sessionIds));
  } catch (error) {
    console.error("[code-mode] finished sessions not saved", error);
  }

  return { sessionIds };
}

export const useFinishedSessionsStore = create<FinishedSessionsState>(
  (set) => ({
    clear: (sessionId) =>
      set((state) =>
        state.sessionIds.includes(sessionId)
          ? save(state.sessionIds.filter((id) => id !== sessionId))
          : state
      ),
    finish: (sessionId) =>
      set((state) =>
        state.sessionIds.includes(sessionId)
          ? state
          : save([...state.sessionIds, sessionId].slice(-MAX_SESSIONS))
      ),
    sessionIds: readSaved(),
  })
);
