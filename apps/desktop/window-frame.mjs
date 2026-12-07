import { nativeTheme } from "electron";

// The web app draws its own 40px title bar. Overlay colors follow its
// --sidebar and --muted-foreground tokens so the native buttons blend in.
export const titleBarOverlay = () =>
  nativeTheme.shouldUseDarkColors
    ? { color: "#111113", height: 40, symbolColor: "#a1a1aa" }
    : { color: "#fafafa", height: 40, symbolColor: "#737373" };

/** The title bar of the main window and of the first launch page. */
export const windowFrame = () => ({
  ...(process.platform === "darwin" && {
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 14, y: 14 },
  }),
  ...(process.platform === "win32" && {
    titleBarOverlay: titleBarOverlay(),
    titleBarStyle: "hidden",
  }),
});
