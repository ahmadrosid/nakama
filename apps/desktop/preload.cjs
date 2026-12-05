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

// Observe the existing web preference without exposing native APIs to the page.
window.addEventListener("DOMContentLoaded", () => {
  // The web CSS reserves room for native window controls on this platform.
  document.documentElement.dataset.desktop = process.platform;

  // Only the local server's pages can open the app's Nakama Cloud sign-in.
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
