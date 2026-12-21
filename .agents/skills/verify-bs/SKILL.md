---
name: verify-bs
description: >-
  Verify the current UI change in BrowserOS (browseros-neo MCP) on a dev app
  this session starts from its own worktree, on its own ports, with a snapshot
  of the user's ~/.nakama data. Use when the user says /verify-bs, "verify
  using browseros", or asks to see a web change working in the real app.
---

# Verify in BrowserOS on this session's own dev app

Each session runs its own API and Vite from its own worktree, so several
sessions can check changes at the same time. Each one works on its own
snapshot of the user's `~/.nakama` data, so nothing it does changes the live
data. Do not use `agent:ui`, Playwright or the built-in browser. Do not use or
stop the user's own app on 3003 / 4310.

## Data rules

- Never start an API with `NAKAMA_CONFIG_DIR=~/.nakama`. An API that starts
  on the live folder fails every workflow run that is `running`, runs every
  `running` automation again, and restarts the live pm2 workers from your
  worktree. Start and stop only with `scripts/verify-env.sh`.
- Never read, print or copy `~/.config/nakama/dev-secrets.env`, `config.ini`,
  or a key or token file. The script passes the key to the API.
- The snapshot has the real provider keys, OAuth logins and channel tokens.
  What leaves the machine is real: a chat turn costs tokens, a sent message
  reaches a real person, an automation run calls real services.
- Do not connect or start a channel (WhatsApp, Telegram, Discord, Slack,
  Teams) or the automation worker in the snapshot. The live worker holds the
  same login.
- Screenshots show real data. Keep them on this machine; attach one to a PR
  or send it to a service only when the user asks.

## Steps

1. **Find what to check.** Read the diff (`git diff main...HEAD` plus
   uncommitted changes). Name the screen, the route, and the 1–3 states the
   change touches. Find the route in `apps/web/src/App.tsx`.
2. **Get a worktree on the code to check.** Use this session's worktree if it
   has one. Else `git worktree add ../nakama-verify-<branch> <branch>`. A
   branch can be checked out in one worktree only; if another has it, use
   `git worktree add --detach <path> <branch>`. New worktree: run
   `bun install` in it first. Never switch the branch of a checkout that is
   not yours.
3. **Start the app** from the worktree root:

   ```bash
   .agents/skills/verify-bs/scripts/verify-env.sh start
   ```

   It copies `~/.nakama` to `~/.cache/nakama-verify/<id>/data`, sets every
   worker to off in the copy, picks two free ports (web from 3010, API from
   4311), starts the API and Vite, and waits until both answer. It prints
   `web=`, `api=`, `data=` and `logs=`. Use these values; do not pick ports or
   start servers by hand. A failed start prints the log and leaves nothing
   behind. `status` prints the values again.
4. **Open BrowserOS.** Load the `browseros-neo` tools. `name_session` (category
   `testing-and-qa`), `tabs action="list"`, then `tabs action="new"` with
   `<web>/<route>`. Never work in the user's own tabs. The app is on
   `verify.localhost`, so it has its own cookie and never signs the user out
   of their app on `localhost:3003`. If it shows the sign-in page, ask the
   user to sign in on your BrowserOS tab (`request_human_help`, kind `login`).
   `stop` keeps that sign-in for the next `start`, until it expires.
5. **Drive it.** `snapshot mode="interactive"` → `act` by ref → `screenshot`
   for each state. Wait with `wait for="text"`, not a fixed pause.
6. **Do what the check needs.** Save, create, edit or delete when the goal
   needs it; no need to ask first, and no cleanup: the writes go to the
   snapshot and `stop` removes it. For an action that leaves the machine
   (send, run an automation, call a connected service), do it only when the
   check needs it and report each one. Close any tab the app opened in your
   group (for example an OAuth page).
7. **Stop the app** when the check is done, unless the user wants it kept:

   ```bash
   .agents/skills/verify-bs/scripts/verify-env.sh stop
   ```

   It stops the API, Vite and the private pm2 daemon, then deletes the
   snapshot. Pass on its warning if it names a login that refreshed in the
   snapshot. Do not delete anything under `~/.nakama` or `~/.cache` by hand.
8. **Report.** Numbered list: each state checked, pass or fail, one line
   each. Give the URL you used. State that the data was a snapshot and the
   time it was taken. List each action that left the machine. Name what you
   did not check and why. Keep your BrowserOS tab open.

## Notes

- Built-in plugin changes (`packages/plugins/*`) show only after the plugin is
  reinstalled on your dev app.
- The service worker does not run under Vite dev, so the "Notify me when a
  reply is ready" switch stays disabled there.
- A bug you find: say what you saw and where; fix it only if the user asks.
- The snapshot is a copy from the start time. A change the user makes in
  their own app after that does not show; `stop` then `start` takes a new one.
- A login that refreshes its token in the snapshot (ChatGPT, an MCP OAuth
  server) can make the token in the live data stale. Do not sign in again or
  reconnect a provider in the snapshot unless the check is about that.
- A branch with a database migration migrates the snapshot only.
- To check against other data, set `NAKAMA_VERIFY_SOURCE=<folder>` on `start`.
