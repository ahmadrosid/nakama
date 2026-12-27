import { afterEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import type { AcpPlanMode } from "./acp-plan-mode";
import {
  type AcpProviderOptions,
  createAcpProvider,
  getAcpConfigOptions,
  setAcpConfigOption,
  stopAcpSession,
} from "./acp-provider";

const FAKE_AGENT = fileURLToPath(
  new URL("../../testing/acp-fake-agent.ts", import.meta.url)
);

const SESSION_KEY = "plan-mode-test";

/** A chat on an agent that plans as Codex does. */
function planChat({
  args = [],
  ...plan
}: Partial<AcpPlanMode> & { args?: string[] }) {
  const options: AcpProviderOptions = {
    agent: { args: [FAKE_AGENT, "--plan", ...args], command: process.execPath },
    cwd: process.cwd(),
    plan: {
      planIsReply: false,
      read: async () => ({
        approvedPromptId: null,
        plan: null,
        planMode: true,
      }),
      save: async () => undefined,
      settings: { collaboration_mode: "plan", mode: "read-only" },
      ...plan,
    },
    sessionKey: SESSION_KEY,
  };

  const provider = createAcpProvider(options);

  const send = async (content: string, signal?: AbortSignal, system = "") =>
    (
      await provider.generateChat({
        messages: [{ content, role: "user" }],
        signal,
        system,
      })
    ).content;

  return { options, send };
}

afterEach(() => stopAcpSession(SESSION_KEY));

describe("ACP plan turns", () => {
  test("an older turn that ends late does not unlock the plan turn", async () => {
    let planMode = false;

    const { send } = planChat({
      read: async () => ({ approvedPromptId: null, plan: null, planMode }),
    });

    await send("hi");

    const stop = new AbortController();
    const older = send("wait-300 hi", stop.signal);

    await Bun.sleep(100);
    stop.abort();
    planMode = true;

    expect(await send("wait-600 edit-file")).toEndWith("edit: no");
    await older;
  }, 20_000);

  test("a settings change is refused while the plan turn starts", async () => {
    // The turn waits for a command list that this agent never sends.
    const { options, send } = planChat({ args: ["--no-commands"] });
    await getAcpConfigOptions(options);
    const turn = send("/unknown", undefined, "system");
    await Bun.sleep(500);

    await expect(
      setAcpConfigOption(options, "mode", "agent-full-access")
    ).rejects.toMatchObject({ status: 409 });
    expect(await turn).toStartWith("read-only/plan");
  }, 20_000);

  test("a stop before the prompt is sent ends the turn", async () => {
    const stop = new AbortController();

    const { send } = planChat({
      read: async () => {
        stop.abort();

        return { approvedPromptId: null, plan: null, planMode: false };
      },
    });

    await expect(send("hi", stop.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
  }, 20_000);

  test("a plan that saves on the second try ends the turn without an error", async () => {
    let tries = 0;

    const { send } = planChat({
      save: async () => {
        tries += 1;

        if (tries === 1) {
          throw new Error("too long");
        }
      },
    });

    expect(await send("submit-plan twice")).toEndWith("plan: no");
    expect(tries).toBe(2);
  }, 20_000);
});
