import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { activatePlugin, type PluginClientContext } from "./plugin-runtime";

// The pages that the create-plugin skill scaffolds, built by its own script and
// run by the real plugin host with the real UI kit.
const SCRIPT = join(
  import.meta.dir,
  "../../../../packages/core/src/skills/bundled/create-plugin/scripts/new-plugin.mjs"
);

type HostCall = PluginClientContext["host"]["call"];

let workspace = "";

const cleanups: Array<() => Promise<void>> = [];

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), "nakama-plugin-layouts-"));
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

afterAll(() => rm(workspace, { force: true, recursive: true }));

async function openPage(layout: string, call: HostCall, record = "item") {
  const pluginId = `demo-${layout}-${record}`;

  const scaffold = Bun.spawnSync(
    [
      "bun",
      SCRIPT,
      pluginId,
      "Demo",
      `--${layout}`,
      ...(record === "item" ? [] : [`--record=${record}`]),
    ],
    { cwd: workspace, timeout: 30_000 }
  );

  expect(scaffold.stderr.toString()).toBe("");
  expect(scaffold.exitCode).toBe(0);

  const controller = new AbortController();

  const runtime = await activatePlugin(
    await import(join(workspace, "plugin-drafts", pluginId, "ui/app.js")),
    {
      host: { call },
      orgId: "org-a",
      pluginId,
      signal: controller.signal,
      theme: "light",
    }
  );

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(createElement(runtime.Page)));

  cleanups.push(async () => {
    await act(async () => root.unmount());
    runtime.dispose();
    container.remove();
  });

  return container;
}

async function click(container: HTMLElement, text: string) {
  const button = [...container.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === text
  );

  if (!button) {
    throw new Error(`No button "${text}"`);
  }

  await act(async () => button.click());
}

const items = [
  {
    id: "1",
    name: "Dune",
    notes: "Desert planet",
    status: "doing",
    updated_at: "2026-10-01T00:00:00Z",
  },
  {
    id: "2",
    name: "Emma",
    notes: "Highbury",
    status: "done",
    updated_at: "2026-10-02T00:00:00Z",
  },
];

test("the data layout lists each record with its status", async () => {
  const page = await openPage("data", async () => ({ items }));

  expect(page.querySelectorAll("tbody tr")).toHaveLength(2);
  expect(
    [...page.querySelectorAll("[data-tone]")].map((badge) =>
      badge.getAttribute("data-tone")
    )
  ).toEqual(["warning", "good"]);
});

async function drag(card: Element, column: Element) {
  const fire = (target: Element, type: string) =>
    act(async () => {
      const event = new window.Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { dataTransfer: { setData: () => undefined } });
      target.dispatchEvent(event);
    });

  await fire(card, "dragstart");
  await fire(column, "dragover");
  await fire(column, "drop");
}

test("the board layout saves a dropped card and puts it back when the save fails", async () => {
  let stored = items;
  let fail = false;
  const saves: Array<Parameters<HostCall>[1]> = [];

  const page = await openPage("board", async (action, input) => {
    if (action === "save_item") {
      saves.push(input);

      if (fail) {
        throw new Error("offline");
      }

      stored = stored.map((item) =>
        item.id === "1" ? { ...item, status: "done" } : item
      );
    }

    return { items: stored };
  });

  const columns = () => [...page.querySelectorAll(".plugin-board-column")];

  const counts = () =>
    columns().map(
      (column) => column.querySelectorAll(".plugin-board-card").length
    );

  const card = () => {
    const found = [...page.querySelectorAll(".plugin-board-card")].find(
      (element) => element.textContent?.includes("Dune")
    );

    if (!found) {
      throw new Error("No card");
    }

    return found;
  };

  expect(counts()).toEqual([0, 1, 1]);

  await drag(card(), columns()[2]);
  expect(saves).toEqual([{ id: "1", status: "done" }]);
  expect(counts()).toEqual([0, 0, 2]);

  fail = true;
  await drag(card(), columns()[0]);
  expect(counts()).toEqual([0, 0, 2]);
  expect(page.querySelector('[role="alert"]')).not.toBeNull();
});

test("a renamed record saves an edit and shows a plain day as the local day", async () => {
  const zone = process.env.TZ;
  process.env.TZ = "America/New_York";

  cleanups.push(async () => {
    if (zone === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = zone;
    }
  });

  const calls: Array<Parameters<HostCall>> = [];

  const page = await openPage(
    "board",
    async (...call) => {
      calls.push(call);

      return { events: [{ ...items[0], updated_at: "2026-10-01" }] };
    },
    "event"
  );

  expect(page.querySelector(".plugin-board-meta")?.textContent).toContain(
    new Intl.DateTimeFormat(undefined, {
      day: "numeric",
      month: "short",
    }).format(new Date(2026, 9, 1))
  );

  await click(page, "Dune");
  const form = document.querySelector("form");

  await act(async () => {
    form?.dispatchEvent(
      new window.Event("submit", { bubbles: true, cancelable: true })
    );
  });

  expect(calls.find(([action]) => action === "save_event")?.[1]).toEqual({
    id: "1",
    name: "Dune",
    notes: "Desert planet",
    status: "doing",
  });
});

test("the detail layout opens the clicked record", async () => {
  const page = await openPage("detail", async () => ({ items }));
  const title = () => page.querySelector('[data-slot="card-title"]');

  expect(title()?.textContent).toBe("Dune");
  await click(page, "Emma");
  expect(title()?.textContent).toBe("Emma");
  expect(page.querySelector("[data-open]")).not.toBeNull();
  await click(page, "Back");
  expect(page.querySelector("[data-open]")).toBeNull();
});

test("the dashboard layout shows the numbers and the records", async () => {
  const page = await openPage("dashboard", async () => ({
    rows: [{ id: "1", name: "Basic", status: "Live", value: 12 }],
    stats: [
      { label: "Orders", value: "12" },
      { label: "Refunds", value: "1" },
    ],
    trend: [{ label: "Mon", value: 3 }],
  }));

  expect(page.querySelectorAll(".plugin-stat")).toHaveLength(2);
  expect(page.querySelectorAll("tbody tr")).toHaveLength(1);
});

test("the feed layout groups events by day and shows more on request", async () => {
  const events = Array.from({ length: 30 }, (_, index) => ({
    at: index < 10 ? "2026-10-02T12:00:00Z" : "2026-10-01T12:00:00Z",
    id: String(index),
    status: "ok",
    title: `Run ${index}`,
  }));

  const page = await openPage("feed", async () => ({ events }));

  expect(page.querySelectorAll("section")).toHaveLength(2);
  expect(page.querySelectorAll(".plugin-row")).toHaveLength(25);
  await click(page, "Show more");
  expect(page.querySelectorAll(".plugin-row")).toHaveLength(30);
});

test("the settings layout shows a failed load and recovers on retry", async () => {
  let fail = true;

  const page = await openPage("settings", async () => {
    if (fail) {
      throw new Error("offline");
    }

    return {
      settings: { apiUrl: "https://api.test", enabled: true, hasApiKey: true },
    };
  });

  expect(page.querySelector('[role="alert"]')).not.toBeNull();
  expect(page.querySelector("form")).toBeNull();

  fail = false;
  await click(page, "Try again");

  expect(page.querySelector('[role="alert"]')).toBeNull();
  expect(
    page.querySelector<HTMLInputElement>('input[aria-label="API URL"]')?.value
  ).toBe("https://api.test");
});

test("the sheet layout saves typed and pasted cells and marks a failed save", async () => {
  let fail = false;
  const saves: Array<Parameters<HostCall>[1]> = [];

  const page = await openPage("sheet", async (action, input) => {
    if (action === "read_sheet") {
      return {
        columns: [
          { id: "a", name: "Name" },
          { id: "b", name: "Cost" },
        ],
        rows: [{ cells: { a: "Rent" }, id: "r1" }],
      };
    }

    saves.push(input);

    if (fail) {
      throw new Error("offline");
    }

    return { added: [], saved: 1 };
  });

  const find = <T extends Element>(selector: string) => {
    const element = page.querySelector<T>(selector);

    if (!element) {
      throw new Error(`No ${selector}`);
    }

    return element;
  };

  const editor = () => find<HTMLInputElement>(".plugin-sheet-editor");

  const press = (target: Element, key: string) =>
    act(async () => {
      target.dispatchEvent(
        new window.KeyboardEvent("keydown", { bubbles: true, key })
      );
    });

  const grid = find(".plugin-sheet-grid");

  // The first key opens the editor with that text; the rest is typed in it.
  const type = async (value: string) => {
    await press(grid, value.charAt(0));
    expect(editor().value).toBe(value.charAt(0));
    editor().value = value;
  };

  const text = (count: number) =>
    [...page.querySelectorAll("tbody tr")]
      .slice(0, count)
      .map((row) =>
        [...row.querySelectorAll("td")].map((cell) => cell.textContent)
      );

  const scrollTo = (top: number) =>
    act(async () => {
      grid.scrollTop = top;
      grid.dispatchEvent(new window.Event("scroll", { bubbles: true }));
    });

  const selected = () => find(".plugin-sheet-ref").textContent;

  expect(text(3)).toEqual([
    ["Name", "Cost"],
    ["Rent", ""],
    ["", ""],
  ]);

  // The first cell below the names is selected, so typing renames nothing.
  expect(selected()).toBe("A2");

  // Tab goes right, then on to the next line.
  await press(grid, "Tab");
  await type("1200");
  await press(editor(), "Tab");
  expect(selected()).toBe("A3");
  expect(saves).toEqual([
    { cells: [{ column: "b", row: "r1", value: "1200" }], newRows: [] },
  ]);

  // A scroll away from the open editor keeps it; Escape drops the text.
  await type("Lost");
  await scrollTo(1100);
  expect(editor().value).toBe("Lost");
  await press(editor(), "Escape");
  await scrollTo(0);
  expect(saves).toHaveLength(1);

  // A copied block with a quoted cell adds the rows it needs.
  await act(async () => {
    const event = new window.Event("paste", {
      bubbles: true,
      cancelable: true,
    });

    Object.assign(event, {
      clipboardData: { getData: () => 'Desk\t"1 ""big"""\nLamp\t40\n' },
    });
    grid.dispatchEvent(event);
  });

  expect(text(5)).toEqual([
    ["Name", "Cost"],
    ["Rent", "1200"],
    ["Desk", '1 "big"'],
    ["Lamp", "40"],
    ["", ""],
  ]);
  expect(saves.at(-1)).toMatchObject({
    newRows: [expect.any(String), expect.any(String)],
  });

  // Row 1 renames a column.
  await press(grid, "ArrowUp");
  await press(grid, "ArrowUp");
  await type("Item");
  await press(editor(), "Enter");
  expect(saves.at(-1)).toEqual({ id: "a", name: "Item" });
  expect(selected()).toBe("A2");

  fail = true;
  await type("Table");
  await press(editor(), "Enter");
  expect(text(2)[1]).toEqual(["Table", "1200"]);
  expect(page.querySelectorAll("td[data-failed]")).toHaveLength(1);
  expect(page.querySelector('[role="alert"]')).not.toBeNull();
});
