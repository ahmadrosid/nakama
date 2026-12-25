---
name: verify-desktop
description: >-
  Verify a change in the Nakama desktop app (Electron) from this worktree:
  Code mode screens, desktop-only routes (NAKAMA_DESKTOP=1) such as
  /v1/code/*, or anything that needs the Electron user agent. Use when the
  user says /verify-desktop or asks to check a change "in the desktop app".
---

# Verify in the desktop app

The web dev app (`verify-bs`) cannot show Code mode or desktop-only routes: it
has no Electron user agent and its API runs without `NAKAMA_DESKTOP`. This
recipe runs the real desktop app from this worktree and drives its window over
the Chrome DevTools Protocol (CDP).

## Data

`bun run desktop` runs this checkout's server on `~/.nakama-desktop-dev-source`,
never on `~/.nakama`. That folder is the user's own dev data and is not a
snapshot: remove every record you add, by name, before you stop.

## Steps

1. **Start** from the worktree root, in the background:

   ```bash
   NAKAMA_DESKTOP_DEBUG_PORT=9339 bun run desktop
   ```

   Wait until `curl -s http://127.0.0.1:9339/json/list` lists a `page`. The
   window opens on `/chat`, in Code mode.
2. **Drive** with `scripts/cdp.mjs` (from this skill folder):

   ```bash
   bun cdp.mjs eval '<js expression or async IIFE>'   # returns the value
   bun cdp.mjs evalfront '<js>'                       # same, window focused
   bun cdp.mjs shot <file.png>                        # screenshot
   ```

   Click by role or text (`[aria-label="Code mode"]`, a link whose text is
   `Settings`). The app's own client is at
   `await import("/src/lib/client.ts")` for test records.
3. **Stop** the background task. Check that no process still holds the port.

## Gotchas

- The window is often behind other windows and not focused. Base UI then
  holds a closed dialog in its exit state, and it looks open. Use
  `evalfront` for any check of open or close timing.
- The first switch to Agent mode on fresh dev data opens the provider setup
  wizard. Choose "Set up later" to go on.
- With no provider saved, provider pickers and status checks have nothing to
  show. Add an OpenAI-compatible provider at `http://127.0.0.1:9/v1` (a closed
  port), so nothing leaves the machine, and delete it at the end.
- `osascript` window commands can hang on an Accessibility prompt. Use
  `evalfront` instead.
