---
name: release
description: >-
  Cut a Nakama release and roll it out to production: check main, bump the
  patch version, tag, publish GitHub release notes with a user-facing
  "What's new" section, wait for the Docker image, roll it out on the
  withnakama.com platform image page in BrowserOS (browseros-neo MCP), and
  validate on nakama.withnakama.com. Use when the user says /release, "create a
  release", "cut vX.Y.Z", or "release to production".
---

# Release Nakama and roll it out

Two parts. Part A makes a GitHub release and its Docker image. Part B puts that
image on the hosted platform. Do Part B only when the user asks for production.

Run every `gh` call outside the sandbox. Prefer `gh api` (REST) to `gh pr` /
`gh release view --json`, which time out here.

## Part A: GitHub release

1. **Use a clean checkout of `main`.** If the user's checkout has other work,
   make a worktree: `git worktree add ../nakama-release origin/main`. Never
   switch the branch of a checkout that has someone else's changes.
2. **Find the range.**
   ```bash
   gh api repos/ahmadrosid/nakama/releases/latest --jq .tag_name
   git log --oneline <last-tag>..origin/main
   ```
3. **Check the risk.** Read the diff for DB schema or migration changes
   (`packages/db/sql`, `packages/db/src/adapters`), auth and access changes,
   `Dockerfile` and `.docker/runtime-deps`, and old config files that must
   still load. Tell the user about any behavior change that users will notice.
   Look at each dependency bump of a channel worker (`apps/platform/*`): the
   image has only the worker's `dist`, so a file the bundle does not include is
   missing in production while source tests pass. v0.4.85 broke WhatsApp so.
4. **Bump the version.** Next patch after the latest release. Only root
   `package.json` changes. Commit straight to `main`, as earlier releases did.
   Do not tag yet.
   ```bash
   sed -i '' 's/"version": "X.Y.Z"/"version": "X.Y.Z+1"/' package.json
   git commit -m "chore: release vX.Y.Z+1" package.json
   git push origin HEAD:main
   ```
5. **Test the commit you will tag.** Unit tests do not run on a push to `main`,
   so start them by hand. Lint and types run only on PRs, so run them here.
   ```bash
   gh api -X POST repos/ahmadrosid/nakama/actions/workflows/unit-tests.yml/dispatches -f ref=main
   bun run check:ci && bun run knip
   gh api "repos/ahmadrosid/nakama/actions/workflows/unit-tests.yml/runs?event=workflow_dispatch&per_page=3" \
     --jq '.workflow_runs[] | "\(.id) \(.head_sha) \(.status) \(.conclusion)"'
   ```
   The run's `head_sha` must be the bump commit. Wait for `success`. If
   something fails, stop and tell the user.
6. **Tag, then wait for the image.** Only a `v*` tag builds images, and the
   build also moves `latest`, so tag only a tested commit.
   ```bash
   git tag vX.Y.Z+1 <sha> && git push origin vX.Y.Z+1
   gh api "repos/ahmadrosid/nakama/actions/runs?branch=vX.Y.Z+1&per_page=5" \
     --jq '.workflow_runs[] | "\(.name) | \(.status) | \(.conclusion)"'
   ```
   "Docker Publish" must end with `success`. Do not trust a watcher that says
   nothing; read the run state yourself, and give each wait a time limit.
7. **Publish the notes** when the image exists, because they tell users to
   update. The account menu item **What's new** opens
   `releases/tag/v<running version>`, so users read this page. Put a short
   section for users on top, then the generated list:
   ```markdown
   ## What's new

   ### New
   - **<Feature>.** <One plain sentence on what the user can do> (#PR).

   ### Changed — please read
   - **<Change>.** <What works differently, and who it affects> (#PR).

   ### Fixed
   - <One line> (#PR).
   ```
   Leave out a group that has no items. Leave out docs, tests and refactors.
   ```bash
   gh api repos/ahmadrosid/nakama/releases/generate-notes \
     -f tag_name=vNEW -f previous_tag_name=vOLD --jq .body >> notes.md
   gh release create vNEW --title vNEW --notes-file notes.md --latest
   ```
   Keep `notes.md` in the scratchpad, not in the repo.

## Part B: production rollout

8. **Get the digest.** The image tag has no `v`. Check the method on the live
   version first: its digest must match the "Live" row on the page.
   ```bash
   T=$(curl -s "https://ghcr.io/token?scope=repository:ahmadrosid/nakama:pull" \
     | python3 -I -c 'import sys,json;print(json.load(sys.stdin)["token"])')
   curl -sI -H "Authorization: Bearer $T" \
     -H "Accept: application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json" \
     https://ghcr.io/v2/ahmadrosid/nakama/manifests/X.Y.Z | grep -i docker-content-digest
   ```
9. **Roll out in BrowserOS.** Load the `browseros-neo` `run` tool, make a task
   with `neo.createTask`, and open `https://withnakama.com/admin/platform-image`
   in it. If it does not connect, ask the user to restart BrowserOS neo.
   - Fill **New image reference** with
     `ghcr.io/ahmadrosid/nakama:X.Y.Z@sha256:<digest>`.
   - Click **Roll out image**. A dialog asks you to type `ROLLOUT`. Type it and
     click **Confirm rollout** only when the user asked for production in this
     conversation.
10. **Watch the rollout.** The canary goes first, then the rest. The row marked
    "Canary" names it; it is not always `nakama`. In the first seconds the page
    can show the old rollout's text, so trust the "Running" column.
    Read the "Rollout of X.Y.Z" region: status, "N of N instances updated",
    and the Detail column. "Host operation ensure is running" and "Waiting
    for another replacement on this host" are normal. Stop and tell the user
    if a row says failed or rolled back.
11. **Validate on our own instance.** In BrowserOS open
    `https://nakama.withnakama.com/` and reload until it serves the new
    version. A short "Bad Gateway" during its restart is normal. Open the
    account menu, and check that the footer shows `Nakama X.Y.Z` and
    **What's new** links to `releases/tag/vX.Y.Z`. Check any feature in this
    release that is visible on that page. Take a screenshot.
12. **Check that a channel worker starts.** A page that answers does not prove
    this: the workers are separate processes. On the same instance open
    `/profiles/<id>/channels/whatsapp` of an agent with WhatsApp set up.
    - Not linked: the page must show "Waiting for scan" with a QR code. Press
      **Start connection** first if it is offline. Do not scan the code.
    - Linked: the status must be connected.
    - Do the same on the page of each other channel this release changed, if an
      agent there uses it. Name the channels you could not check.
    - Never disconnect or reconnect a linked number for this check.

    If a worker does not start, tell the user at once and offer the revert.
13. **Finish.** Wait for "Complete" and N of N updated before you report.

## Roll back

On the platform image page, each older image in **Rollout history** has a
**Revert to X.Y.Z** button. Use it only when the user asks.

## Report

Numbered list, one line each: release URL, image reference, rollout result
(N of N, failures), instance checks and channel worker check (pass or fail).
Say what you did not check.
Keep the BrowserOS tabs open.
