import { afterEach, expect, spyOn, test } from "bun:test";
import type {
  MfaPolicyResponse,
  MfaTotpStartResponse,
  MfaTotpVerifyResponse,
} from "@nakama/core/contract";
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { client } from "@/lib/client";
import * as passkeyLib from "@/lib/passkey";
import { MfaSettingsCard } from "./MfaSettingsCard";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

async function settle() {
  await act(() => Bun.sleep(10));
}

type MfaFlags = {
  backupCodesEnabled?: boolean;
  mfaEnabled?: boolean;
  passkeyEnabled?: boolean;
};

async function renderCard(flags: MfaFlags) {
  // SAFETY: The test returns only the field the card reads.
  const policy = { enabled: true } as MfaPolicyResponse;

  const spies = [
    spyOn(client, "getMfaPolicy").mockResolvedValue(policy),
    // SAFETY: The card reads only uri.
    spyOn(client, "startTotp").mockResolvedValue({
      uri: "otpauth://totp/Nakama:ada@example.com?secret=ABC",
    } as MfaTotpStartResponse),
    // SAFETY: The card reads only backupCodes.
    spyOn(client, "verifyTotp").mockResolvedValue({
      backupCodes: ["totp-code-1", "totp-code-2"],
    } as MfaTotpVerifyResponse),
    spyOn(client, "disableMfa").mockResolvedValue({ enabled: false }),
    spyOn(client, "generateBackupCodes").mockResolvedValue({
      backupCodes: ["fresh-code-1", "fresh-code-2"],
    }),
  ] as const;

  // SAFETY: The card reads only user and refreshSession.
  const auth = {
    refreshSession: () => Promise.resolve(),
    user: {
      email: "ada@example.com",
      id: "user_ada",
      isPlatformAdmin: false,
      ...flags,
    },
  } as AuthContextValue;

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  cleanups.push(async () => {
    for (const spy of spies) {
      spy.mockRestore();
    }

    await act(async () => root.unmount());
    container.remove();
  });

  await act(async () =>
    root.render(
      <AuthContext.Provider value={auth}>
        <MfaSettingsCard />
      </AuthContext.Provider>
    )
  );
  await settle();

  const [, startTotp, verifyTotp, disableMfa, generateBackupCodes] = spies;

  return { disableMfa, generateBackupCodes, startTotp, verifyTotp };
}

function buttons(label: string): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].filter(
    (element) => element.textContent?.trim() === label
  );
}

async function click(label: string, index = 0) {
  const target = buttons(label).at(index);

  if (!target) {
    throw new Error(`missing button ${label}`);
  }

  await act(async () => target.click());
  await settle();
}

function field(id: string): HTMLInputElement | null {
  return document.querySelector<HTMLInputElement>(`#${id}`);
}

async function typeInto(id: string, value: string) {
  const element = field(id);

  if (!element) {
    throw new Error(`missing #${id}`);
  }

  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )?.set?.call(element, value);
    element.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}

function pageText(): string {
  return document.body.textContent ?? "";
}

test("adding an authenticator verifies the code and shows the new backup codes", async () => {
  const card = await renderCard({});

  await click("Add authenticator");
  expect(field("mfa-code")).not.toBeNull();

  await typeInto("mfa-code", "123456");
  await click("Verify and enable");

  expect(card.verifyTotp).toHaveBeenCalledWith("123456");
  expect(field("mfa-code")).toBeNull();
  expect(pageText()).toContain("totp-code-1");
});

test("disabling the authenticator goes from the confirm to the code dialog", async () => {
  const card = await renderCard({ mfaEnabled: true });

  await click("Disable authenticator");
  await click("Continue");

  expect(buttons("Continue")).toHaveLength(0);
  expect(field("disable-mfa-code")).not.toBeNull();

  await typeInto("disable-mfa-code", "654321");
  await click("Disable MFA");

  expect(card.disableMfa).toHaveBeenCalledWith({ code: "654321" });
  expect(field("disable-mfa-code")).toBeNull();
});

test("a backup code disables the authenticator, and cancel clears the dialog", async () => {
  const card = await renderCard({ mfaEnabled: true });

  await click("Disable authenticator");
  await click("Continue");
  await click("Use a backup code instead");
  await typeInto("disable-mfa-backup-code", "old-code");
  await click("Cancel");

  expect(field("disable-mfa-backup-code")).toBeNull();

  await click("Disable authenticator");
  await click("Continue");

  expect(field("disable-mfa-backup-code")).toBeNull();
  expect(field("disable-mfa-code")?.value).toBe("");

  await click("Use a backup code instead");
  await typeInto("disable-mfa-backup-code", " abcd-1234 ");
  await click("Disable MFA");

  expect(card.disableMfa).toHaveBeenCalledWith({ backupCode: "abcd-1234" });
});

test("new backup codes ask for the authenticator code when there is no passkey", async () => {
  const card = await renderCard({ mfaEnabled: true });

  await click("Generate codes");
  await typeInto("backup-mfa-code", "111222");
  await click("Generate codes", -1);

  expect(card.generateBackupCodes).toHaveBeenCalledWith({ mfaCode: "111222" });
  expect(field("backup-mfa-code")).toBeNull();
  expect(pageText()).toContain("fresh-code-1");
});

test("adding a passkey asks for the authenticator code when one is set up", async () => {
  // The browser prompt is out of reach here, so the flow ends at start.
  const startPasskey = spyOn(client, "startPasskey").mockRejectedValue(
    new Error("stopped")
  );

  try {
    await renderCard({ mfaEnabled: true });
    await click("Add passkey");
    expect(startPasskey).not.toHaveBeenCalled();

    await typeInto("add-passkey-code", "123456");
    await click("Continue");
    expect(startPasskey).toHaveBeenLastCalledWith({ mfaCode: "123456" });
    expect(field("add-passkey-code")).not.toBeNull();
  } finally {
    startPasskey.mockRestore();
  }
});

test("adding the first factor as a passkey asks for no code", async () => {
  const startPasskey = spyOn(client, "startPasskey").mockRejectedValue(
    new Error("stopped")
  );

  try {
    await renderCard({});
    await click("Add passkey");
    expect(startPasskey).toHaveBeenCalledWith({});
  } finally {
    startPasskey.mockRestore();
  }
});

test("adding an authenticator asks for the passkey when one is set up", async () => {
  // SAFETY: The card passes the credential on without reading it.
  const passkey = { id: "key" } as Awaited<
    ReturnType<typeof passkeyLib.getPasskey>
  >;

  const spies = [
    spyOn(client, "getPasskeyLoginOptions").mockResolvedValue({
      challenge: "challenge",
      options: {},
    }),
    spyOn(passkeyLib, "getPasskey").mockResolvedValue(passkey),
  ];

  try {
    const card = await renderCard({ passkeyEnabled: true });
    await click("Add authenticator");

    expect(card.startTotp).toHaveBeenLastCalledWith({
      passkey,
      passkeyChallenge: "challenge",
    });
    expect(field("mfa-code")).not.toBeNull();
  } finally {
    for (const spy of spies) {
      spy.mockRestore();
    }
  }
});

test("adding a passkey closes an open authenticator setup", async () => {
  // SAFETY: The card passes the credential on without reading it.
  const passkey = { id: "key" } as Awaited<
    ReturnType<typeof passkeyLib.createPasskey>
  >;

  const spies = [
    spyOn(client, "startPasskey").mockResolvedValue({
      challenge: "challenge",
      options: {},
    }),
    spyOn(passkeyLib, "createPasskey").mockResolvedValue(passkey),
    spyOn(client, "verifyPasskey").mockResolvedValue({
      backupCodes: ["passkey-code-1"],
      enabled: true,
    }),
  ];

  try {
    await renderCard({});
    await click("Add authenticator");
    expect(field("mfa-code")).not.toBeNull();

    await click("Add passkey");
    expect(pageText()).toContain("passkey-code-1");
    expect(field("mfa-code")).toBeNull();
  } finally {
    for (const spy of spies) {
      spy.mockRestore();
    }
  }
});
