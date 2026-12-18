import { expect, mock, test } from "bun:test";
import { AgentPlanState } from "./plan-tool";

test("the plan cache drops the oldest plan and reads it back from the row", async () => {
  const rows = new Map<string, string>();

  const getSessionPlan = mock(
    async (sessionId: string) => rows.get(sessionId) ?? null
  );

  const state = new AgentPlanState({
    getSessionPlan,
    updateSessionPlan: async (sessionId: string, plan: string | null) => {
      rows.set(sessionId, plan ?? "");

      return true;
    },
  });

  for (let index = 0; index <= 200; index++) {
    await state.write(`session_${index}`, `plan ${index}`);
  }

  // The newest plans come from the cache.
  expect(await state.get("session_200")).toBe("plan 200");
  expect(getSessionPlan).not.toHaveBeenCalled();

  // The oldest one left the cache, so it is read from its row.
  expect(await state.get("session_0")).toBe("plan 0");
  expect(getSessionPlan).toHaveBeenCalledWith("session_0");
});

test("a write that updates no row is not cached as saved", async () => {
  const state = new AgentPlanState({
    getSessionPlan: async () => "old plan",
    updateSessionPlan: async () => false,
  });

  expect(await state.write("session_gone", "new plan")).toBeNull();
  expect(await state.get("session_gone")).toBe("old plan");
});
