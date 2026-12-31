import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { app, dialog, safeStorage } from "electron";

export async function loadDesktopSecretsKey() {
  if (
    !safeStorage.isEncryptionAvailable() ||
    safeStorage.getSelectedStorageBackend?.() === "basic_text"
  ) {
    // Electron picks the store from the desktop's name, so it misses a keyring
    // that runs on a desktop it does not know, such as Sway or i3.
    throw new Error(
      process.platform === "linux"
        ? "Nakama needs GNOME Keyring or KWallet to protect your keys. Install and unlock one, then open Nakama again. If a keyring already runs, start Nakama with --password-store=gnome-libsecret."
        : "Unlock the operating-system credential store before starting Nakama."
    );
  }

  const keyDir = app.getPath("userData");
  const keyPath = join(keyDir, "secrets-key.enc");
  await mkdir(keyDir, { mode: 0o700, recursive: true });

  try {
    return safeStorage.decryptString(await readFile(keyPath));
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw new Error("Cannot unlock the saved Nakama secrets key.");
    }
  }

  const key = randomBytes(32).toString("base64");
  await writeFile(keyPath, safeStorage.encryptString(key), {
    flag: "wx",
    mode: 0o600,
  });

  return key;
}

export async function exportRecoveryKey() {
  const key = await loadDesktopSecretsKey();

  const { canceled, filePath } = await dialog.showSaveDialog({
    defaultPath: "nakama-recovery-key.txt",
    title: "Save Nakama recovery key",
  });

  if (canceled || !filePath) {
    return;
  }

  await writeFile(filePath, `${key}\n`, { flag: "wx", mode: 0o600 });
  await dialog.showMessageBox({
    detail: "Keep this file separate from your Nakama backup.",
    message: "Recovery key saved",
    type: "info",
  });
}

export async function importRecoveryKey(runtime, dataDir) {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    properties: ["openFile"],
    title: "Open Nakama recovery key",
  });

  if (canceled || !filePaths[0]) {
    return;
  }

  const key = (await readFile(filePaths[0], "utf8")).trim();

  if (
    Buffer.from(key, "base64").length !== 32 ||
    Buffer.from(key, "base64").toString("base64") !== key
  ) {
    throw new Error("The recovery key file is invalid.");
  }

  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("NAKAMA_"))
  );

  const child = spawn(
    join(runtime, "bin", process.platform === "win32" ? "bun.exe" : "bun"),
    ["run", "apps/server/dist/index.js"],
    {
      cwd: runtime,
      env: {
        ...env,
        DATABASE_URL: `file:${join(dataDir, "sqlite/nakama.sqlite")}`,
        NAKAMA_CHECK_SECRETS_KEY: "1",
        NAKAMA_CONFIG_DIR: dataDir,
        NAKAMA_HOST: "127.0.0.1",
        NAKAMA_PORT: "0",
        NAKAMA_SECRETS_KEY: key,
        PATH: `${join(runtime, "bin")}${delimiter}${process.env.PATH ?? ""}`,
      },
      stdio: "ignore",
      windowsHide: true,
    }
  );

  const code = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", resolve);
  });

  if (code !== 0) {
    throw new Error("This recovery key cannot unlock the saved Nakama data.");
  }

  const keyPath = join(app.getPath("userData"), "secrets-key.enc");
  const nextPath = `${keyPath}.next`;
  await writeFile(nextPath, safeStorage.encryptString(key), {
    flag: "wx",
    mode: 0o600,
  });
  await rename(nextPath, keyPath);
  // An AppImage unmounts when it quits, so its own executable is gone by then.
  app.relaunch(
    process.env.APPIMAGE ? { execPath: process.env.APPIMAGE } : undefined
  );
  app.quit();
}
