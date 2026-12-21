import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import {
  installCodeSimulator,
  validSimulatorInput,
} from "../code-simulator.mjs";

test("the simulator validates normalized points and rejects unbounded or unknown input", () => {
  expect(
    validSimulatorInput({ action: "swipe", payload: [0.2, 0.8, 1, 0] })
  ).toBe(true);
  expect(validSimulatorInput({ action: "tap", payload: [0, Number.NaN] })).toBe(
    false
  );
  expect(validSimulatorInput({ action: "tap", payload: [0, 1.1] })).toBe(false);
  expect(validSimulatorInput({ action: "key", payload: "Escape" })).toBe(false);
  expect(validSimulatorInput({ action: "rotate" })).toBe(true);
  expect(
    validSimulatorInput({ action: "tap", landscape: true, payload: [0.5, 0.5] })
  ).toBe(true);
  expect(
    validSimulatorInput({ action: "tap", landscape: 1, payload: [0.5, 0.5] })
  ).toBe(false);
  expect(
    validSimulatorInput({ action: "text", landscape: true, payload: "a" })
  ).toBe(false);
  expect(validSimulatorInput({ action: "rotate", payload: 90 })).toBe(false);
  expect(
    validSimulatorInput({ action: "text", payload: "é".repeat(129) })
  ).toBe(false);
});

test("simulator requests need a fresh grant from the local server for the same chat", async () => {
  const child = Object.assign(new EventEmitter(), { connected: true });
  const mainFrame = { url: "http://localhost:4310/chat" };
  let handler;

  const window = Object.assign(new EventEmitter(), {
    isMinimized: () => false,
    isVisible: () => true,
    webContents: Object.assign(new EventEmitter(), {
      ipc: {
        handle: (_name, callback) => {
          handler = callback;
        },
      },
      mainFrame,
    }),
  });

  const event = { senderFrame: mainFrame };
  installCodeSimulator(window, "http://localhost:4310", {
    child,
    companion: "/unused",
    helper: "/unused",
  });

  expect(
    await handler({ senderFrame: { url: mainFrame.url } }, "challenge", "one")
  ).toBeNull();
  const challenge = await handler(event, "challenge", "one");

  const grant = {
    challenge,
    orgId: "org",
    sessionId: "one",
    type: "nakama:simulator-grant",
    userId: "user",
  };

  child.emit("message", { ...grant, sessionId: "other" });
  expect(await handler(event, "ready", "one")).toBeNull();

  child.emit("message", grant);
  expect(await handler(event, "ready", "one")).toBe(true);
  expect(await handler(event, "hide", "other")).toBeNull();
  expect(await handler(event, "hide", "one")).toBe(true);
  child.emit("message", grant);
  expect(await handler(event, "hide", "one")).toBeNull();

  const abandoned = await handler(event, "challenge", "one");
  expect(await handler(event, "hide", "one")).toBe(true);
  child.emit("message", { ...grant, challenge: abandoned });
  expect(await handler(event, "hide", "one")).toBeNull();

  const current = await handler(event, "challenge", "one");
  child.emit("message", { ...grant, challenge: current });
  window.webContents.emit("did-start-navigation", { isMainFrame: true });
  expect(await handler(event, "hide", "one")).toBeNull();
  window.emit("closed");
  expect(child.listenerCount("message")).toBe(0);
});
