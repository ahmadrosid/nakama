"use strict";

const { contextBridge, ipcRenderer } = require("electron");

// Only the app's own first launch page gets the choice bridge.
if (
  window.location.protocol === "file:" &&
  window.location.pathname.endsWith("/first-run.html")
) {
  contextBridge.exposeInMainWorld("nakamaFirstRun", {
    cancel: () => ipcRenderer.invoke("nakama:first-run-cancel"),
    choose: (choice) => ipcRenderer.invoke("nakama:first-run", choice),
    onCode: (show) =>
      ipcRenderer.on("nakama:first-run-code", (_event, code) =>
        show(String(code))
      ),
  });
}

// An install from before Code mode opens where its chats are. The mode switch
// writes the same key, so a pick always wins.
if (process.argv.includes("--nakama-agent-first")) {
  try {
    if (!localStorage.getItem("nakama-app-mode")) {
      localStorage.setItem("nakama-app-mode", "agent");
    }
  } catch {
    // Storage can be unavailable on error pages.
  }
}

// Code mode's folder picker. Main answers only the app's own page.
if (window.location.protocol !== "file:") {
  contextBridge.exposeInMainWorld("nakamaDesktop", {
    ...(process.argv.includes("--nakama-code-browser") && {
      codeBrowser: (action, id, value) =>
        ipcRenderer.invoke("nakama:code-browser", action, id, value),
    }),
    ...(process.argv.includes("--nakama-code-simulator") && {
      codeSimulator: (action, sessionId, value) =>
        ipcRenderer.invoke("nakama:code-simulator", action, sessionId, value),
      // The agent of a chat launched an app; returns how to stop listening.
      onCodeSimulatorOpen: (show) => {
        const listener = (_event, sessionId) => show(String(sessionId));
        ipcRenderer.on("nakama:code-simulator-open", listener);

        return () => ipcRenderer.off("nakama:code-simulator-open", listener);
      },
    }),
    ...(process.platform === "darwin" && {
      onScrollEnd: (listener) => {
        const onEnd = () => listener();
        ipcRenderer.on("nakama:scroll-end", onEnd);

        return () => {
          ipcRenderer.off("nakama:scroll-end", onEnd);
        };
      },
      swipeEnabled: () => ipcRenderer.invoke("nakama:swipe-enabled"),
    }),
    pickFolder: () => ipcRenderer.invoke("nakama:pick-folder"),
    showInFolder: (folder) =>
      ipcRenderer.invoke("nakama:show-in-folder", String(folder)),
  });

  // The web CSS drops the traffic-light space while the window is full screen.
  ipcRenderer.on("nakama:full-screen", (_event, fullScreen) => {
    document.documentElement.toggleAttribute(
      "data-full-screen",
      fullScreen === true
    );
  });
}

// Observe the existing web preference without exposing other native APIs.
window.addEventListener("DOMContentLoaded", () => {
  // The web CSS reserves room for native window controls on this platform.
  document.documentElement.dataset.desktop = process.platform;

  if (!process.env.NAKAMA_DESKTOP_URL && window.location.protocol !== "file:") {
    document.documentElement.dataset.desktopCloud = "1";
    window.addEventListener("nakama:cloud-sign-in", () =>
      ipcRenderer.send("nakama:cloud-sign-in")
    );
  }

  const syncTheme = () => {
    let theme = document.documentElement.dataset.theme;

    if (!theme) {
      try {
        theme = localStorage.getItem("nakama-theme");
      } catch {
        // Storage can be unavailable on error pages.
      }
    }

    ipcRenderer.send(
      "nakama:theme",
      ["light", "dark", "system"].includes(theme) ? theme : "system"
    );
  };

  new MutationObserver(syncTheme).observe(document.documentElement, {
    attributeFilter: ["data-theme"],
    attributes: true,
  });
  syncTheme();
});
