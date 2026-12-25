import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { ThemeContext } from "@/context/theme-context-shared";
import { client } from "@/lib/client";
import { AcceptInvitePage } from "./AcceptInvitePage";

afterEach(() => {
  mock.restore();
  document.body.replaceChildren();
});

async function submitInvite(
  refreshSession: AuthContextValue["refreshSession"],
  isAuthenticated = false
) {
  const partialAuth: Partial<AuthContextValue> = {
    isAuthenticated,
    refreshSession,
  };

  // SAFETY: AcceptInvitePage reads only these two fields from the auth context.
  const auth = partialAuth as AuthContextValue;

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={["/accept-invite?token=tok"]}>
        <AuthContext.Provider value={auth}>
          <ThemeContext.Provider
            value={{
              resolvedTheme: "light",
              setTheme: () => {},
              theme: "light",
              toggleTheme: () => {},
            }}
          >
            <Routes>
              <Route element={<AcceptInvitePage />} path="/accept-invite" />
              <Route element={<h1>Login</h1>} path="/login" />
            </Routes>
          </ThemeContext.Provider>
        </AuthContext.Provider>
      </MemoryRouter>
    );
  });

  const password = container.querySelector<HTMLInputElement>("#password");

  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )?.set?.call(password, "guest-password");
    password?.dispatchEvent(new window.Event("input", { bubbles: true }));
  });

  await act(async () => {
    container.querySelector("form")?.requestSubmit();
  });

  return { container, root };
}

test("a pending invite shows the waiting screen and opens no session", async () => {
  spyOn(client, "acceptOrgInvite").mockResolvedValue({
    email: "guest@acme.com",
    orgId: "org_acme",
    pending: true,
    role: "member",
  });
  const refreshSession = mock(async () => undefined);

  const { container, root } = await submitInvite(refreshSession);

  expect(container.querySelector("h1")?.textContent).toBe(
    "Waiting for approval"
  );
  expect(refreshSession).not.toHaveBeenCalled();

  await act(async () => root.unmount());
});

test("an invite for a user with MFA goes to login and opens no session", async () => {
  spyOn(client, "acceptOrgInvite").mockResolvedValue({
    email: "guest@acme.com",
    orgId: "org_acme",
    pending: false,
    role: "member",
    signInRequired: true,
  });
  const refreshSession = mock(async () => undefined);

  const { container, root } = await submitInvite(refreshSession);

  expect(container.querySelector("h1")?.textContent).toBe("Login");
  expect(refreshSession).not.toHaveBeenCalled();

  await act(async () => root.unmount());
});

test("an MFA invite in a signed-in tab refreshes the orgs and still goes to login", async () => {
  spyOn(client, "acceptOrgInvite").mockResolvedValue({
    email: "guest@acme.com",
    orgId: "org_acme",
    pending: false,
    role: "member",
    signInRequired: true,
  });

  const refreshSession = mock(async () => {
    throw new Error("offline");
  });

  const { container, root } = await submitInvite(refreshSession, true);

  expect(refreshSession).toHaveBeenCalledTimes(1);
  expect(container.querySelector("h1")?.textContent).toBe("Login");

  await act(async () => root.unmount());
});
