import { afterEach, expect, spyOn, test } from "bun:test";
import { NakamaApiError } from "@nakama/core/api-error";
import type { AuthUserResponse } from "@nakama/core/contract";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { AppContext, type AppContextValue } from "@/context/app-context-shared";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { ThemeContext } from "@/context/theme-context-shared";
import { client } from "@/lib/client";
import { LoginPage } from "./LoginPage";

type LoginCall = Parameters<AuthContextValue["login"]>;

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup();
  }
});

const MFA_REQUIRED = new NakamaApiError("MFA verification required.", 401);

function passkeyRequired(totpEnabled: boolean): NakamaApiError {
  return new NakamaApiError(
    "Passkey verification required.",
    401,
    undefined,
    [],
    {
      totpEnabled,
    }
  );
}

/** Each login call takes the next answer; an Error is thrown. */
function renderLogin(answers: Array<Error | AuthUserResponse>) {
  const calls: LoginCall[] = [];

  const options = spyOn(client, "getPasskeyLoginOptions").mockResolvedValue({
    challenge: "challenge",
    options: {},
  });

  // SAFETY: LoginPage reads only isAuthenticated and login.
  const auth = {
    isAuthenticated: false,
    login: (...args: LoginCall) => {
      calls.push(args);
      const answer = answers.shift();

      return answer instanceof Error || !answer
        ? Promise.reject(answer ?? new Error("no answer"))
        : Promise.resolve(answer);
    },
  } as AuthContextValue;

  // SAFETY: LoginPage reads only health.
  const app = { health: null } as AppContextValue;

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
    options.mockRestore();
  });

  act(() => {
    root.render(
      <ThemeContext.Provider
        value={{
          resolvedTheme: "light",
          setTheme: () => undefined,
          theme: "light",
          toggleTheme: () => undefined,
        }}
      >
        <AppContext.Provider value={app}>
          <AuthContext.Provider value={auth}>
            <MemoryRouter initialEntries={["/login"]}>
              <Routes>
                <Route element={<LoginPage />} path="/login" />
                <Route element={<p>chat page</p>} path="/chat" />
              </Routes>
            </MemoryRouter>
          </AuthContext.Provider>
        </AppContext.Provider>
      </ThemeContext.Provider>
    );
  });

  return { calls, container };
}

function field(container: HTMLElement, id: string): HTMLInputElement | null {
  return container.querySelector<HTMLInputElement>(`#${id}`);
}

function button(container: HTMLElement, label: string) {
  return [...container.querySelectorAll("button")].find(
    (item) =>
      item.textContent?.trim() === label ||
      item.getAttribute("aria-label") === label
  );
}

async function typeInto(container: HTMLElement, id: string, value: string) {
  const element = field(container, id);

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

async function click(container: HTMLElement, label: string) {
  const target = button(container, label);

  if (!target) {
    throw new Error(`missing button ${label}`);
  }

  await act(async () => {
    target.click();
    await Bun.sleep(10);
  });
}

async function submit(container: HTMLElement) {
  await act(async () => {
    container.querySelector("form")?.requestSubmit();
    await Bun.sleep(10);
  });
}

async function signIn(container: HTMLElement) {
  await typeInto(container, "email", "ada@example.com");
  await typeInto(container, "password", "secret-password");
  await submit(container);
}

test("an MFA prompt asks for a code and back returns to the password form", async () => {
  const { calls, container } = renderLogin([MFA_REQUIRED, MFA_REQUIRED]);

  await signIn(container);

  expect(field(container, "login-mfa-code")).not.toBeNull();
  expect(field(container, "password")).toBeNull();

  await click(container, "Back to sign in");

  expect(field(container, "password")).not.toBeNull();
  expect(field(container, "login-mfa-code")).toBeNull();

  await submit(container);

  expect(calls).toHaveLength(2);
  expect(calls[1]?.[2]).toEqual({ backupCode: undefined, mfaCode: undefined });
});

test("a backup code is sent as a backup code, not as an MFA code", async () => {
  const { calls, container } = renderLogin([MFA_REQUIRED, new Error("Wrong")]);

  await signIn(container);
  await click(container, "Use a backup code instead");
  await typeInto(container, "login-backup-code", " abcd-1234 ");
  await submit(container);

  expect(calls[1]?.[2]).toEqual({
    backupCode: "abcd-1234",
    mfaCode: undefined,
  });
});

test("a passkey prompt with an authenticator falls back to the authenticator code", async () => {
  const { calls, container } = renderLogin([
    passkeyRequired(true),
    new Error("Wrong"),
  ]);

  await signIn(container);
  await click(container, "Use authenticator instead");

  expect(field(container, "login-backup-code")).toBeNull();

  await typeInto(container, "login-mfa-code", "123456");
  await submit(container);

  expect(calls[1]?.[2]).toEqual({ backupCode: undefined, mfaCode: "123456" });
});

test("a passkey prompt without an authenticator falls back to a recovery code only", async () => {
  const { container } = renderLogin([passkeyRequired(false)]);

  await signIn(container);
  await click(container, "Use a recovery code");

  expect(field(container, "login-backup-code")).not.toBeNull();
  expect(button(container, "Use authenticator instead")).toBeUndefined();
});

test("a later MFA prompt does not keep the earlier passkey fallback", async () => {
  const { container } = renderLogin([passkeyRequired(false), MFA_REQUIRED]);

  await signIn(container);
  await click(container, "Use a recovery code");
  await click(container, "Back to sign in");
  await submit(container);

  expect(field(container, "login-mfa-code")).not.toBeNull();
  expect(button(container, "Use a backup code instead")).toBeDefined();
});
