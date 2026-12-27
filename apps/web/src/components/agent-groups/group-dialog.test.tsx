import { expect, spyOn, test } from "bun:test";
import { setImmediate } from "node:timers/promises";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { client as apiClient } from "@/lib/client";
import { GroupDialog } from "./group-dialog";

test("a photo of a wrong type drops the photo chosen before it", async () => {
  spyOn(apiClient, "listProfiles").mockResolvedValue({ profiles: [] });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <GroupDialog onClose={() => {}} />
      </QueryClientProvider>
    )
  );

  const photo = () => document.querySelector("#group-form img");

  const choose = async (file: File, shown: boolean) => {
    const input =
      document.querySelector<HTMLInputElement>('input[type="file"]')!;

    Object.defineProperty(input, "files", {
      configurable: true,
      value: [file],
    });

    await act(async () =>
      input.dispatchEvent(new window.Event("change", { bubbles: true }))
    );

    const deadline = Date.now() + 2000;

    while (Boolean(photo()) !== shown && Date.now() < deadline) {
      await act(() => setImmediate());
    }
  };

  await choose(new window.File(["png"], "a.png", { type: "image/png" }), true);
  expect(photo()).not.toBeNull();

  await choose(
    new window.File(["text"], "a.txt", { type: "text/plain" }),
    false
  );
  expect(photo()).toBeNull();

  await act(async () => root.unmount());
  container.remove();
});
