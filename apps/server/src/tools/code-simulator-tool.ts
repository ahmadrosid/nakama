import type { ToolDefinition } from "@nakama/core";
import { z } from "zod";
import { askDesktop } from "./ask-desktop";
import { buildForSimulator, endSimulatorBuild } from "./code-simulator-build";

/** The simulator runs in the desktop app on this Mac, which starts the server. */
export function isDesktopSimulatorAvailable(): boolean {
  return (
    process.platform === "darwin" &&
    process.env.NAKAMA_DESKTOP_SIMULATOR === "1" &&
    process.connected === true
  );
}

const SIMULATOR_ACTIONS = [
  "devices",
  "build",
  "launch",
  "screenshot",
  "inspect",
  "tap",
  "swipe",
  "type",
  "key",
  "home",
  "rotate",
] as const;

const SIMULATOR_KEYS = [
  "Backspace",
  "Delete",
  "Enter",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
] as const;

const simulatorCommand = z.object({
  action: z.enum(SIMULATOR_ACTIONS),
  app: z.string().min(1).max(4096).optional(),
  device: z.string().min(1).max(200).optional(),
  key: z.enum(SIMULATOR_KEYS).optional(),
  label: z.string().min(1).max(500).optional(),
  project: z.string().min(1).max(4096).optional(),
  scheme: z.string().min(1).max(200).regex(/^[^-]/).optional(),
  text: z.string().min(1).max(256).optional(),
  toX: z.number().min(0).max(4096).optional(),
  toY: z.number().min(0).max(4096).optional(),
  x: z.number().min(0).max(4096).optional(),
  y: z.number().min(0).max(4096).optional(),
});

/** Chats whose turn used the simulator, so the desktop app must let it go. */
const simulatorSessions = new Set<string>();

/** `codingAgent` names an agent that must ask before it builds or launches. */
export function createCodeSimulatorTool(codingAgent?: string): ToolDefinition {
  return {
    description: `Run and control an iOS app in the iPhone Simulator panel of this Code session. build runs xcodebuild for a scheme of the .xcodeproj or .xcworkspace in project, and returns the .app path for launch. launch boots the iPhone, opens the panel, installs and starts the built .app, and returns a screenshot; without app it only opens the iPhone. When a call answers running or waiting, call it again with the same input to wait. inspect lists the elements on the screen with x,y,width,height frames; screenshot shows it. tap takes a label from inspect, or x and y; swipe goes from x,y to toX,toY. Both use the pixels of the last screenshot. type enters text in the focused field. The person can take control at any time.${
      codingAgent
        ? " For devices, builds and launches use only this tool: xcodebuild and simctl in your own shell cannot reach the simulator."
        : ""
    }`,
    name: "code_simulator",
    parameters: {
      additionalProperties: false,
      properties: {
        action: { enum: [...SIMULATOR_ACTIONS], type: "string" },
        app: {
          description:
            "launch: path of the built .app, in this project or its Xcode DerivedData.",
          type: "string",
        },
        device: {
          description:
            "build and launch: iPhone name from devices. Defaults to the open one.",
          type: "string",
        },
        key: { enum: [...SIMULATOR_KEYS], type: "string" },
        label: { type: "string" },
        project: {
          description: "build: path of the .xcodeproj or .xcworkspace.",
          type: "string",
        },
        scheme: { description: "build: the scheme to build.", type: "string" },
        text: { type: "string" },
        toX: { type: "number" },
        toY: { type: "number" },
        x: { type: "number" },
        y: { type: "number" },
      },
      required: ["action"],
      type: "object",
    },
    async run(input, context) {
      const { action, project, scheme, ...fields } =
        simulatorCommand.parse(input);

      const root = context.codingWorkspaceRoot;

      if (!root) {
        throw new Error("The simulator needs a Code session with a project.");
      }

      if (context.sessionId) {
        simulatorSessions.add(context.sessionId);
      }

      if (action === "build") {
        if (!(project && scheme)) {
          throw new Error("build needs project and scheme.");
        }

        return buildForSimulator(
          { codingAgent, device: fields.device, project, root, scheme },
          context
        );
      }

      // The desktop app answers a launch in 40 s, and any other action sooner.
      const { image, result } = await askDesktop(
        "simulator",
        { action, fields: { ...fields, codingAgent, root } },
        context,
        60_000
      );

      return image
        ? {
            content: result,
            images: [{ data: image, mediaType: "image/jpeg" }],
          }
        : result;
    },
  };
}

/** Lets the simulator go when the turn that used it is over. */
export function endCodeSimulatorTurn(sessionId: string): void {
  endSimulatorBuild(sessionId);

  if (simulatorSessions.delete(sessionId) && process.connected) {
    process.send?.(
      { sessionId, type: "code-simulator-turn-ended" },
      (error) => {
        if (error) {
          console.error("Cannot release the simulator", error);
        }
      }
    );
  }
}
