import { expect, spyOn, test } from "bun:test";
import { TooltipProvider } from "@nakama/ui/tooltip";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { ThemeProvider } from "@/context/theme-context";
import { client } from "@/lib/client";
import { queryClient } from "@/lib/query-client";

test("a reload on a chat goes from sign-in to the chat with no second loading screen", async () => {
  const previousUrl = window.location.href;

  const previousStorage = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage"
  );

  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: window.localStorage,
  });
  window.history.replaceState(null, "", "/chat/p1/s1");

  const signedIn = Promise.withResolvers<never>();

  const spies = [
    spyOn(client, "getMe").mockReturnValue(signedIn.promise),
    // SAFETY: the shell reads only the id, name and role of an org.
    spyOn(client, "listUserOrgs").mockResolvedValue({
      orgs: [{ id: "org1", name: "Org", role: "member" }],
    } as never),
    // SAFETY: the guards read only these fields of the health response.
    spyOn(client, "health").mockResolvedValue({
      providerConfigured: false,
      userConfigured: true,
    } as never),
    // SAFETY: the page reads only the id, name and skills of a profile.
    spyOn(client, "listProfiles").mockResolvedValue({
      profiles: [{ id: "p1", name: "P1" }],
    } as never),
    spyOn(client, "getSessionStatus").mockResolvedValue({ active: false }),
    spyOn(client, "getSessionMessages").mockResolvedValue({
      channel: "web",
      messageMeta: [],
      messages: [{ content: "hello", role: "user" }],
      model: null,
      questionnaire: null,
      todos: [],
    }),
  ];

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let loadingScreens = 0;

  const observer = new MutationObserver(() => {
    // Only the route loading screen has this height.
    loadingScreens += container.querySelectorAll(".min-h-40").length;
  });

  observer.observe(container, { childList: true, subtree: true });

  try {
    // App loads these two at the same time, and they share most of their files.
    // Bun then takes from 1 s to over 30 s, so load them one by one first.
    await import("@/components/Layout");
    await import("@/pages/ChatPage");

    const { App } = await import("./App");
    // The files App asked for on its own, before any route rendered.
    await Promise.all([
      import("@/components/Layout"),
      import("@/pages/ChatPage"),
    ]);

    await act(async () =>
      root.render(
        <BrowserRouter>
          <ThemeProvider>
            <TooltipProvider>
              <App />
            </TooltipProvider>
          </ThemeProvider>
        </BrowserRouter>
      )
    );

    await act(async () =>
      signedIn.resolve(
        // SAFETY: the shell reads only these fields of the user.
        {
          activeOrgId: "org1",
          email: "user@example.com",
          id: "u1",
          isPlatformAdmin: false,
          orgId: "org1",
        } as never
      )
    );
    await act(() => Bun.sleep(50));

    expect(
      container.querySelector("[data-chat-composer-input]")
    ).not.toBeNull();
    expect(loadingScreens).toBe(0);
  } finally {
    observer.disconnect();
    await act(async () => root.unmount());
    container.remove();
    queryClient.clear();

    for (const spy of spies) {
      spy.mockRestore();
    }

    window.history.replaceState(null, "", previousUrl);

    if (previousStorage) {
      Object.defineProperty(globalThis, "localStorage", previousStorage);
    } else {
      Reflect.deleteProperty(globalThis, "localStorage");
    }
  }
  // The first import compiles the whole chat page.
}, 30_000);
