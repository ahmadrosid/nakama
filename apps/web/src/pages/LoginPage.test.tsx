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
import * as passkeyLib from "@/lib/passkey";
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

type PasskeyOptions = Awaited<ReturnType<typeof client.getPasskeyLoginOptions>>;

const PASSKEY_OPTIONS: PasskeyOptions = { challenge: "challenge", options: {} };

/**
 * Each login call takes the next answer; an Error is thrown. The passkey
 * prompt rejects unless `passkeyPrompt` says otherwise.
 */
function renderLogin(
  answers: Array<Error | AuthUserResponse | Promise<AuthUserResponse>>,
  {
    passkeyOptions = () => Promise.resolve(PASSKEY_OPTIONS),
    passkeyPrompt = () => Promise.reject(new Error("cancelled")),
  }: {
    passkeyOptions?: () => Promise<PasskeyOptions>;
    passkeyPrompt?: typeof passkeyLib.getPasskey;
  } = {}
) {
  const calls: LoginCall[] = [];

  const options = spyOn(client, "getPasskeyLoginOptions").mockImplementation(
    passkeyOptions
  );

  const prompt = spyOn(passkeyLib, "getPasskey").mockImplementation(
    passkeyPrompt
  );

  const cancel = spyOn(passkeyLib, "cancelPasskey").mockImplementation(
    () => undefined
  );

  // SAFETY: LoginPage reads only isAuthenticated and login.
  const auth = {
    isAuthenticated: false,
    login: (...args: LoginCall) => {
      calls.push(args);
      const answer = answers.shift();

      if (answer instanceof Promise) {
        return answer;
      }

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
    prompt.mockRestore();
    cancel.mockRestore();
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

  return { calls, cancel, container, prompt };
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

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;

  const promise = new Promise<T>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

test("back while passkey options load stays on the password form", async () => {
  const options = deferred<PasskeyOptions>();

  const { container, prompt } = renderLogin([passkeyRequired(false)], {
    passkeyOptions: () => options.promise,
  });

  await signIn(container);
  await click(container, "Back to sign in");

  await act(async () => {
    options.resolve(PASSKEY_OPTIONS);
    await Bun.sleep(10);
  });

  expect(field(container, "password")).not.toBeNull();
  expect(prompt).not.toHaveBeenCalled();
});

test("back cancels a pending passkey prompt and ignores its answer", async () => {
  const credential =
    deferred<Awaited<ReturnType<typeof passkeyLib.getPasskey>>>();

  const { calls, cancel, container } = renderLogin([passkeyRequired(false)], {
    passkeyPrompt: () => credential.promise,
  });

  await signIn(container);
  await click(container, "Back to sign in");

  expect(cancel).toHaveBeenCalled();

  await act(async () => {
    // SAFETY: LoginPage passes the credential through without reading it.
    credential.resolve({} as Awaited<ReturnType<typeof passkeyLib.getPasskey>>);
    await Bun.sleep(10);
  });

  expect(calls).toHaveLength(1);
  expect(field(container, "password")).not.toBeNull();
});

test("the code fallback shows when passkey options fail to load", async () => {
  const { container } = renderLogin([passkeyRequired(true)], {
    passkeyOptions: () => Promise.reject(new Error("offline")),
  });

  await signIn(container);

  expect(button(container, "Use authenticator instead")).toBeDefined();
});

test("an empty code is not sent", async () => {
  const { calls, container } = renderLogin([passkeyRequired(false)]);

  await signIn(container);
  await click(container, "Use a recovery code");
  await typeInto(container, "login-backup-code", "   ");
  await submit(container);

  expect(calls).toHaveLength(1);
  expect(field(container, "login-backup-code")).not.toBeNull();
});

test("passkey sign-in is locked while a password sign-in runs", async () => {
  const { container } = renderLogin([
    new Promise<AuthUserResponse>(() => undefined),
  ]);

  await signIn(container);

  expect(
    button(container, "Sign in with a passkey")?.hasAttribute("disabled")
  ).toBe(true);
});

test("Nakama Desktop offers Nakama Cloud sign-in, a browser does not", async () => {
  let asked = 0;

  const onAsk = () => {
    asked += 1;
  };

  window.addEventListener("nakama:cloud-sign-in", onAsk);
  cleanups.push(() => {
    window.removeEventListener("nakama:cloud-sign-in", onAsk);
    delete document.documentElement.dataset.desktopCloud;
  });

  const browser = renderLogin([]);

  await act(async () => undefined);
  expect(button(browser.container, "Sign in to Nakama Cloud")).toBeUndefined();

  document.documentElement.dataset.desktopCloud = "1";
  const desktop = renderLogin([]);

  await act(async () => undefined);
  act(() => button(desktop.container, "Sign in to Nakama Cloud")?.click());

  expect(asked).toBe(1);
});
