import { nativeTheme } from "electron";

// On Windows the web app draws its own 40px title bar. Overlay colors follow
// its --sidebar and --muted-foreground tokens so the native buttons blend in.
export const titleBarOverlay = () =>
  nativeTheme.shouldUseDarkColors
    ? { color: "#111113", height: 40, symbolColor: "#a1a1aa" }
    : { color: "#fafafa", height: 40, symbolColor: "#737373" };

/** The title bar of the main window and of the first launch page. */
export const windowFrame = () => ({
  ...(process.platform === "darwin" && {
    titleBarStyle: "hiddenInset",
    // Centered in the web app's 48px macOS title bar.
    trafficLightPosition: { x: 14, y: 18 },
  }),
  ...(process.platform === "win32" && {
    titleBarOverlay: titleBarOverlay(),
    titleBarStyle: "hidden",
  }),
});

/** Full screen has no window controls, so the page drops their space. */
export function syncFullScreen(window) {
  const send = (fullScreen) => {
    // The window can close while it is full screen.
    if (window.isDestroyed() || window.webContents.isDestroyed()) {
      return;
    }

    window.webContents.send("nakama:full-screen", fullScreen);
  };

  window.on("enter-full-screen", () => send(true));
  window.on("leave-full-screen", () => send(false));
  window.webContents.on("did-finish-load", () => send(window.isFullScreen()));
}
