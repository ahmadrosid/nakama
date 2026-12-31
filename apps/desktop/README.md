# Nakama Desktop

The existing Nakama web app with a bundled local server. Opening the app starts the server automatically; quitting stops the server and its background workers. No separate Bun, Node, Docker, or Nakama server installation is needed.

## Windows installation

Windows installer builds target Windows 10 build 19041+ and Windows 11 x64. In [desktop releases](https://github.com/ahmadrosid/nakama/releases?q=desktop-v), look for `Nakama-<version>-x64-Setup.exe`. Run it to install for your Windows account, then open Nakama and complete setup. Updates and uninstalling preserve your saved data. A signed installer may still show a Windows SmartScreen warning.

**Do not install the unsigned `.msix` from older releases.** It is a Partner Center upload, not an installer you can double-click. New builds keep that package in the `nakama-windows-store` workflow artifact for Store submission only.

Releases through 0.1.8 do not include the EXE. Until the first signed Windows installer is published and verified, use the [web demo](https://demo.getnakama.cloud/) or [run Nakama with Docker](../../README.md#docker). There is no public Microsoft Store link yet.

## Develop and build

From an Apple Silicon Mac, a Windows x64 or a Linux x64 machine with this Git checkout and Bun installed:

```sh
bun install
bun run desktop
```

`bun run desktop` opens Electron on the web dev server, so web edits reload in the window, with Code mode on. It runs this checkout's server as the desktop app does, on its own data in `~/.nakama-desktop-dev-source`, so you set up a provider there once and it never touches `~/.nakama`. Set `NAKAMA_DESKTOP_DEBUG_PORT=9339` to open a DevTools port for automation. To run the bundled local server as a packaged app does, use `bun run --cwd apps/desktop dev:runtime`.

Create the macOS app, DMG, and ZIP:

```sh
bun run --cwd apps/desktop package
```

On Windows x64, create the full NSIS installer:

```powershell
bun run --cwd apps/desktop package:windows
```

On Linux x64, create the AppImage:

```sh
bun run --cwd apps/desktop package:linux
```

There is no public Linux download or automatic update yet. To build one in CI, select **Actions → Desktop Release → Run workflow → Artifact: linux** and download `nakama-linux-appimage`.

- The app needs GNOME Keyring or KWallet. Electron does not detect the keyring on some desktops, such as Sway or i3. Start the app there with `--password-store=gnome-libsecret`.
- Where the system blocks unprivileged user namespaces, the AppImage starts without the Chromium sandbox. The launcher tests this with `unshare`, so a system that permits `unshare` but blocks the app can stop the start with `No usable sandbox`. Start the app there with `--no-sandbox`, which turns off the Chromium sandbox.

The build includes Bun, the production server and worker dependencies, and the built web UI. Outputs are in `apps/desktop/dist/electron/`. Local builds are unsigned without signing credentials. macOS targets macOS 15 (Sequoia) or later on Apple Silicon; Windows targets Windows 10 build 19041+ and Windows 11 x64. CI tests the unpacked runtime, not an installed GUI.

### Code mode browser preview

To include the browser panel in a desktop package, build `agent-browser` from commit
`aff6125c023b810ea3f2e5deec5379e9a4270bdc` (v0.38.1). In that checkout, apply
[the private pipes patch](scripts/agent-browser-private-pipes.patch) with
`git apply --unidiff-zero`, then run `cargo build --locked --manifest-path cli/Cargo.toml`.
Set `NAKAMA_DESKTOP_PRIVATE_BROWSER` to the absolute path of the resulting
`agent-browser` or `agent-browser.exe` binary before running the package command above.

The package enables Code mode and includes the driver. Install Google Chrome on the
machine that runs the app. In Code mode, enter an HTTP preview URL on `127.0.0.1`
with a port, then start a session.

To use the browser panel in `bun run desktop`, set the same variable when you start it:
`NAKAMA_DESKTOP_PRIVATE_BROWSER=/absolute/path/to/agent-browser bun run desktop`.

## Local data

On first launch, sign in to Nakama or use your own API keys. macOS releases include Code mode (`build:runtime --code-mode`), which makes an account for this computer; builds without it open the normal setup wizard. Configure your model provider as on the web; cloud models still require internet access and provider credentials.

Desktop stores its browser session in `~/Library/Application Support/Nakama Desktop Electron` on macOS, `~/.config/Nakama Desktop Electron` on Linux, or Electron's app-data directory under `Nakama Desktop Electron` on Windows. Store installs may virtualize the Windows app-data location. On macOS, server data is stored in `~/.nakama-desktop` so agent tools do not scan through the protected `~/Library` tree; existing server data is migrated there on first launch. Existing web-server data is not imported. Updates preserve these directories. Server diagnostics are in `server.log`.

A run of the bundled server from source (`bun run --cwd apps/desktop dev:runtime`) is a separate app named `Nakama Dev`. It uses `Nakama Desktop Electron Dev` and `~/.nakama-desktop-dev`, so it does not share data or a secrets key with an installed app. On macOS its keychain item is `Nakama Dev Safe Storage`; macOS can ask for the keychain password again after an Electron update.

The server binds only to `127.0.0.1`, on an available port. Desktop waits for it to start before loading the UI. Closing the app stops its server; automations and channel workers run while the app is open.

To use an existing server instead:

```sh
NAKAMA_DESKTOP_URL=https://nakama.example/chat bun run desktop
```

External links open in the system browser. Remote content has no Node access or exposed native APIs. An isolated preload keeps the native title bar in sync with Nakama's Light, Dark, or System theme. Microphone, camera, and notification permissions remain disabled in this preview. Optional tools that need external programs, such as Python or a coding CLI, still require those programs to be installed.

## Verify

```sh
bun run --cwd apps/desktop test
bun run --cwd apps/desktop build:runtime
bun run --cwd apps/desktop test:runtime
```

The runtime test uses temporary data and verifies setup, saved login after a restart, web serving, and shutdown after the parent disconnects. `NAKAMA_DESKTOP_TEST_RUNTIME` can point it at the `Contents/Resources/runtime` directory of a packaged app.

## Automatic updates

Microsoft Store installs receive updates through the Store; they do not use the GitHub update feed.

Other packaged apps check at startup and every six hours, downloading updates in the background. Choose **Restart now** to stop the local server and workers before installation, or **Later** to keep working. Ordinary quitting does not install an update. Local data is preserved; running tasks are interrupted by a restart.

macOS requires a signed app for automatic updates. Install the first signed release manually if you currently use an unsigned preview. Development runs do not check for updates.

## Publish a release

In GitHub, open **Settings → Environments → code-signing** and add these environment secrets. The release job uses this environment:

| Secret | Value |
| --- | --- |
| `MAC_CSC_LINK` | Base64-encoded Developer ID Application certificate exported as a `.p12`, including its private key |
| `MAC_CSC_KEY_PASSWORD` | Password for the `.p12` |
| `APPLE_ID` | Apple developer account email |
| `APPLE_APP_SPECIFIC_PASSWORD` | App-specific password for notarization |
| `APPLE_TEAM_ID` | Apple developer team ID |

Use the same signing identity for subsequent releases. The workflow requires signing and successful notarization before publishing.

1. Bump `apps/desktop/package.json` to a stable version, run `bun install`, and commit the changes.
2. Push the commit and a matching tag, for example `git tag desktop-v0.2.0` followed by `git push origin desktop-v0.2.0`.
3. The **Desktop Release** workflow builds macOS ARM64 and Windows x64 in parallel, tests the bundled server, signs the installers, notarizes macOS, and publishes the DMG, ZIP, and EXE together. Either installer build failing prevents publication. When the Windows signing values below are not all set, the workflow skips the EXE and publishes macOS alone; that version cannot get an EXE later.

After all installers are published, the workflow promotes `latest-mac.yml` and Windows `latest.yml` independently in the separate `desktop-updates` release. Metadata points to immutable versioned downloads. Retries use published bytes and cannot move either channel backward. If one promotion fails, rerun the publisher to finish it. Do not replace published installers or add an EXE to an incomplete old release; use a new version.

## Windows: EXE signing and first release

The NSIS job uses electron-builder v26 certificate signing. Configure the **code-signing** environment before pushing the next desktop tag:

| Setting | Value |
| --- | --- |
| Secret `WINDOWS_CSC_LINK` | Base64-encoded Authenticode PFX/P12 certificate with its private key |
| Secret `WINDOWS_CSC_KEY_PASSWORD` | Certificate password |
| Variable `WINDOWS_PUBLISHER_NAME` | Exact certificate publisher common name |

Store identity settings do not sign an EXE. If your signing key is hardware-backed or uses Azure Artifact Signing, integrate that provider's v26 signing configuration before enabling releases; do not export a non-exportable key or disable signature verification. With only some of the three values set, the tag also publishes macOS alone.

1. Select **Actions → Desktop Release → Run workflow → Artifact: installer**, using the candidate branch and leaving the tag blank. Manual runs only upload an artifact; they never publish releases or update feeds.
2. Download `nakama-windows-installer`. Once, on disposable standard-user Windows 10 19041+ and Windows 11 accounts, install the EXE and check setup, restart, shutdown, uninstall/reinstall, and saved data. Check the installed uninstaller's Authenticode signature. Record the commit, artifact checksum, OS build, and results.
3. Before the first Windows release, test an actual upgrade between two privately signed, ordered versions with the same identity and a private generic update feed. Check data preservation and worker shutdown; a corrupt download must not replace the app. Build these on an approved signing machine or use separate manual installer runs on test refs, adapting their feed validation to the private URL. Never change the production feed or export CI signing secrets for testing.
4. Tag the exact candidate commit after validation. The tag workflow rebuilds and verifies it; signing timestamps can change the binary checksum. Repeat manual checks only when installer, signing, updater, or shutdown behavior changes.

Use disposable accounts for installed-app checks: the app stores server data under `%USERPROFILE%/.nakama-desktop` and does not honor `NAKAMA_CONFIG_DIR` as a test override. Routine CI does not install or launch the full app. Before announcing Windows availability, verify the public EXE and both update-feed download URLs.

## Windows: Microsoft Store signing

The Windows build produces an **unsigned MSIX for Partner Center upload**. Microsoft signs the package after Store certification; no purchased signing certificate is needed. This does not provide a signed installer for direct GitHub downloads. See [Microsoft's signing options](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options).

1. Register in [Partner Center](https://partner.microsoft.com/dashboard), reserve the app name, and open **Product identity**.
2. Add these GitHub environment secrets under **Settings → Environments → code-signing → Environment secrets**, copying the values exactly. The Windows job uses this environment and its approval rules.

   | Secret | Partner Center value |
   | --- | --- |
   | `WINDOWS_STORE_IDENTITY_NAME` | Package/Identity/Name |
   | `WINDOWS_STORE_PUBLISHER` | Package/Identity/Publisher, including `CN=` |
   | `WINDOWS_STORE_PUBLISHER_DISPLAY_NAME` | Package/Properties/PublisherDisplayName |
   | `WINDOWS_STORE_DISPLAY_NAME` | Reserved app display name |

3. Run **Actions → Desktop Release → Run workflow** on the desired branch with **Artifact: store** (the default). A supplied tag must name an existing desktop release; leave it blank to build the selected branch. Each Store update requires a higher stable desktop package version; the generated fourth version component stays zero.
4. Download the `nakama-windows-store` workflow artifact and upload its `.msix` to the app submission. Complete the listing, privacy policy, screenshots, age rating, and certification questions. Explain `runFullTrust`: Nakama runs an Electron desktop UI and a bundled local Bun server with background workers.
5. Test the installed package through a Store package flight before making it public: first-run setup, chat, restart, worker shutdown, and an update that preserves saved data. The workflow tests the unpacked runtime; it cannot prove installed MSIX behavior or Store acceptance.

To build locally, set the same four environment variables in PowerShell 7 on Windows x64, then run:

```powershell
bun install --frozen-lockfile
bun run --cwd apps/desktop package:store
```

The pinned electron-builder uses its `appx` target to invoke Windows SDK MakeAppx with `.msix` output. Both use the same package manifest format. Required Store tile assets are generated from Nakama's existing icon. The unsigned output is for Store submission; ordinary sideloading requires a separately trusted signature.

### iOS Simulator

macOS releases include the simulator bridge. The **Desktop Release** workflow downloads
the arm64 idb v1.8.0 companion and stops if its SHA-256 is not the pinned one. To move
to a new idb version, change `IDB_VERSION` and `IDB_SHA256` in the workflow together.

For a local package with the bridge, use Go 1.25 or later and unpack the same upstream
release. Set `NAKAMA_DESKTOP_SIMULATOR_COMPANION` to the absolute path of its
`idb_companion` when running `bun run --cwd apps/desktop package`. The runtime build
compiles the Nakama helper and stages the companion with its `Resources` folder.

For `bun run desktop`, unpack the release into `~/.local/share/idb-companion`
or put `idb_companion` on `PATH`, or set the same variable. The launcher builds
the helper and runs the companion from where it is.

With full Xcode and an iOS runtime installed, open a Code chat in a saved project.
Select **Simulator**, choose an iPhone and connect. Use Terminal to build for the
same Simulator destination, install the simulator build and launch it. Switching
panels stops capture. Disconnecting leaves the device and app running.

The Nakama agent has the `code_simulator` tool in this build. Ask it to run the app
on an iPhone: it builds with `bash`, then installs and launches the app, opens the
panel, and reads and uses the screen. It launches only an app built from the chat's
project. **Take control** stops its input until you hand the simulator back. The
agent lets the simulator go when its turn ends.

Claude Code, Codex and OpenCode have the same tool, with a `build` action that runs
`xcodebuild`. The app asks once per chat before one of them builds or launches. After
you allow it, the agent can run any code in the project's build scripts for that chat.
To allow it after a refusal, use **Allow** in the Simulator panel.

The temporary spike baseline is 125 MiB additional peak RSS in a 60-second
preview. The optimization target is 64 MiB. The 512 MB install ceiling needs a
separate release-equivalent check.
