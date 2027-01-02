import { expect, spyOn, test } from "bun:test";
import { CodeTerminalService } from "./code-terminals";

test("a Bun that can freeze on macOS starts no command there", () => {
  const terminals = new CodeTerminalService();
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  const order = spyOn(Bun.semver, "order").mockReturnValue(-1);
  const spawn = spyOn(Bun, "spawn");

  const create = () =>
    terminals.create("chat", process.cwd(), {
      job: { argv: ["sleep", "60"], env: process.env, onExit: () => {} },
      run: "sleep 60",
    });

  try {
    Object.defineProperty(process, "platform", { value: "darwin" });
    expect(create).toThrow("bun upgrade");
    expect(spawn).not.toHaveBeenCalled();

    // Linux does not have the problem.
    Object.defineProperty(process, "platform", { value: "linux" });
    expect(create()).not.toBeNull();
    expect(spawn).toHaveBeenCalledTimes(1);
  } finally {
    Object.defineProperty(process, "platform", platform);
    order.mockRestore();
    spawn.mockRestore();
    terminals.closeAll();
  }
});
