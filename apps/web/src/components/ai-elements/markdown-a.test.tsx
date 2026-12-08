import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import { MarkdownA } from "@/components/ai-elements/markdown-a";
import {
  AuthContext,
  type AuthContextValue,
} from "@/context/auth-context-shared";
import { ADD_MCP_LINK_EVENT } from "@/lib/mcp-config-import";

const HREF = "#add-mcp?name=monid&url=https%3A%2F%2Fmcp.monid.ai%2Fv1&signin=1";

const roots: Root[] = [];

let listeners = new AbortController();

afterEach(async () => {
  listeners.abort();
  listeners = new AbortController();

  for (const root of roots.splice(0)) {
    await act(async () => root.unmount());
  }
});

async function renderLink(href: string, isPlatformAdmin: boolean) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);

  await act(async () => {
    root.render(
      <MemoryRouter>
        <AuthContext.Provider
          // SAFETY: The link reads only the platform admin flag.
          value={{ user: { isPlatformAdmin } } as AuthContextValue}
        >
          <MarkdownA href={href}>Connect monid</MarkdownA>
          <CurrentPath />
        </AuthContext.Provider>
      </MemoryRouter>
    );
  });

  return container;
}

function CurrentPath() {
  return <output>{useLocation().pathname}</output>;
}

function recordAddMcpEvents() {
  const hrefs: string[] = [];

  window.addEventListener(
    ADD_MCP_LINK_EVENT,
    (event) => {
      if (event instanceof window.CustomEvent) {
        // A composer that opens the dialog takes the event.
        event.preventDefault();
        hrefs.push(String(event.detail));
      }
    },
    { signal: listeners.signal }
  );

  return hrefs;
}

test("a platform admin's click on an add-mcp link asks for the filled dialog", async () => {
  const hrefs = recordAddMcpEvents();
  const container = await renderLink(HREF, true);

  await act(async () => {
    container.querySelector("button")?.click();
  });

  expect(hrefs).toEqual([HREF]);
});

test("a click with no composer to take the link opens the MCP settings page", async () => {
  const container = await renderLink(HREF, true);

  await act(async () => {
    container.querySelector("button")?.click();
  });

  expect(container.querySelector("output")?.textContent).toBe("/settings/mcp");
});

test("an add-mcp link is plain text for a member and for a bad URL", async () => {
  const member = await renderLink(HREF, false);
  const badUrl = await renderLink("#add-mcp?name=x&url=javascript:1", true);

  expect(member.querySelector("button, a")).toBeNull();
  expect(member.querySelector("span")?.textContent).toBe("Connect monid");
  expect(badUrl.querySelector("button, a")).toBeNull();
});
