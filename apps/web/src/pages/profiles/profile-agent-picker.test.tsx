import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { ProfileConfigIdentitySection } from "./profile-config-identity-section";

let container: HTMLDivElement;

let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

/** A profile that runs Codex, with one LLM provider model also configured. */
function agentProfileState(left: string[]) {
  return {
    acpCurrentModelSelection: "acp::gpt-5-codex",
    acpEffortOptions: [],
    acpEffortValue: null,
    acpIsSaving: false,
    acpModelGroups: [
      {
        models: [
          {
            id: "gpt-5-codex",
            name: "GPT-5 Codex",
            provider: "acp",
            providerId: "acp",
            providerLabel: "Codex",
          },
        ],
        providerId: "acp",
        providerLabel: "Codex",
      },
    ],
    activeAcpAgentKey: "codex-acp",
    avatarInputRef: createRef<HTMLInputElement>(),
    busy: false,
    canManageProfile: true,
    codingAgentModelGroups: [],
    deleteAvatarMutation: { isPending: false },
    detail: {
      acpAgent: { args: [], command: "codex-acp" },
      id: "profile_1",
      name: "Helper",
      ownerUserId: "someone_else",
    },
    editName: "Helper",
    handleLeaveAcpAgent: async (model: string) => {
      left.push(model);
    },
    isDirty: false,
    providerModelGroups: [
      {
        models: [
          {
            id: "gpt-5",
            name: "GPT-5",
            provider: "openai",
            providerId: "openai",
            providerLabel: "OpenAI",
          },
        ],
        providerId: "openai",
        providerLabel: "OpenAI",
      },
    ],
    saveStatus: "idle",
    uploadAvatarMutation: { isPending: false },
  };
}

async function renderAs(isPlatformAdmin: boolean, left: string[]) {
  await act(async () =>
    root.render(
      <AuthContext.Provider
        value={
          /* SAFETY: The section reads only the user's id and admin flag. */
          { user: { id: "user_1", isPlatformAdmin } } as AuthContextValue
        }
      >
        <ProfileConfigIdentitySection
          state={
            /* SAFETY: The fields the picker reads for an agent profile are set. */
            agentProfileState(left) as never
          }
        />
      </AuthContext.Provider>
    )
  );

  await act(async () =>
    document.body
      .querySelector<HTMLButtonElement>('[aria-label="Select model"]')
      ?.click()
  );

  return [...document.body.querySelectorAll<HTMLElement>("[cmdk-item]")].map(
    (item) => item.textContent
  );
}

test("a member on an agent profile is not offered models they cannot switch to", async () => {
  const left: string[] = [];

  expect(await renderAs(false, left)).toEqual(["Codex: GPT-5 Codex"]);
});

test("a platform admin can leave the agent for an LLM model", async () => {
  const left: string[] = [];
  const items = await renderAs(true, left);

  expect(items).toEqual(["Codex: GPT-5 Codex", "OpenAI: GPT-5"]);

  const gpt = [
    ...document.body.querySelectorAll<HTMLElement>("[cmdk-item]"),
  ].find((item) => item.textContent === "OpenAI: GPT-5");

  await act(async () => gpt?.click());

  expect(left).toEqual(["openai::gpt-5"]);
});
