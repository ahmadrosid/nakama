# Contributing to Nakama

Nakama is a multi-tenant Bun + TypeScript platform for running AI agent teams (orgs, profiles, tools, channels). This guide is for people changing the codebase.

- [README.md](./README.md): product overview and quick start
- [ARCHITECTURE.md](./ARCHITECTURE.md): system design
- [AGENTS.md](./AGENTS.md): authoritative agent/dev notes (layout, tests, docs conventions)
- Discord: https://discord.gg/F8v6DMxvw

The `ee/` folders are under the Elastic License 2.0, not MIT. We do not accept outside contributions to them.

## Prerequisites

- [Bun](https://bun.sh) 1.4+
- git
- [GitHub CLI](https://cli.github.com/) (`gh`) for opening PRs

## Setup

```bash
git clone https://github.com/ahmadrosid/nakama.git
cd nakama
bun install
```

Run the pieces you need:

```bash
bun run dev:server   # API
bun run dev:web      # web dashboard (starts the server if needed)
bun run cli          # terminal client
```

- Local Bun web dashboard: http://localhost:3003
- Docker single-container dashboard (API + web + workers): http://localhost:4310

On a fresh machine the dashboard redirects to the setup wizard: admin account, organization, then an LLM provider key. The [first-time setup guide](https://ahmadrosid.github.io/nakama/first-time-setup) shows each step.

Local data (SQLite database, profile workspaces) lives in `~/.nakama`. Point `NAKAMA_CONFIG_DIR` somewhere else when you want a throwaway instance instead of your real one:

```bash
NAKAMA_CONFIG_DIR=/tmp/nakama-scratch bun run dev:server
```

Secrets saved in Settings are encrypted with `NAKAMA_SECRETS_KEY`. The dev scripts create one on first start in `~/.config/nakama/dev-secrets.env` and reuse it. Keep that file: without it, the secrets you saved locally cannot be read. Set `NAKAMA_SECRETS_KEY` yourself to use another key.

See [AGENTS.md](./AGENTS.md) for Docker run/build scripts and deeper layout notes.

## Choosing an issue

Four searches, depending on what you are after:

| Search | What is in it |
|---|---|
| [`good first issue`](https://github.com/ahmadrosid/nakama/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) | small and self-contained |
| [`stage: now`](https://github.com/ahmadrosid/nakama/issues?q=is%3Aissue+is%3Aopen+label%3A%22stage%3A+now%22) | design settled, ready to build |
| [`help wanted`, unassigned](https://github.com/ahmadrosid/nakama/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22+no%3Aassignee) | the team wants outside help, and it fits in one PR. Empty means everything labelled that way is already claimed |
| [`stale` PRs](https://github.com/ahmadrosid/nakama/pulls?q=is%3Apr+is%3Aopen+label%3Astale) | reviewed, then the author went quiet. Anyone may finish one, see [When work goes quiet](#when-work-goes-quiet) |

A triaged issue carries four labels, and each answers a different question:

| Axis | Values | Question it answers |
|---|---|---|
| type | `bug`, `security`, `enhancement`, `new-feature`, `documentation` | what kind of change is it |
| `priority:` | `critical`, `high`, `medium`, `low` | how much does it hurt |
| `stage:` | `now`, `next`, `later` | is it ready to build |
| `role:` | `BE`, `FE`, `UI`, `UX`, `DevOps`, `QA` | which skills does it need |

Read `stage:` before you start. `stage: now` is ready. `stage: next` is sized but waits for a version cut. `stage: later` still has an open question in the thread, so ask there first, because a PR that guesses the answer usually gets closed.

Hit a bug that has no issue? Open one with the [issue templates](https://github.com/ahmadrosid/nakama/issues/new/choose). A repro someone else can run beats a description.

### Before you start building

Five questions. Any answer of no is worth raising in the issue first, where it
costs nothing.

1. Is the issue's `stage:` label `now`? The table above says what the other two
   values mean.
2. Can an existing package hold the change? AGENTS.md asks for edit over extract,
   and CI fails on a new workspace unless the PR carries the `new-package` label.
3. Does it assume a folder, machine or service the server cannot reach at runtime?
   A deployment is Docker, Kubernetes or the bundled desktop build, and those do
   not see the same filesystem.
4. Does the new abstraction have more than one caller today? A cache, a dedupe, a
   guard or a factory with a single call site gets deleted in review.
5. Does it keep Nakama lean? The ceiling is 512 MB of RAM. If every install pays for
   the change even when nobody uses it (a new process, worker, poller, browser or
   heavy dependency), put a before and after RSS in the PR, or make it a plugin, a
   skill or an MCP server. Bug and security fixes are not blocked by this.

## Workflow

**Claim the issue before you build.** Comment on it and wait to be assigned. An
assignee is the only signal other contributors have: a branch on your fork is
invisible from this repo, so two people can spend a day on the same feature
without either one seeing the other. Before starting, check the open PRs for that
issue number too, not just the issue:

```bash
gh pr list --repo ahmadrosid/nakama --search "<issue-number>"
```

**Who goes first.** The first claim on an issue holds it, counted from the comment,
even if the assignment comes later. Say what you plan to change, so the direction is
agreed before you build. Claimed work gets reviewed first.

- No reply after 2 days on a `stage: now` issue: you may start, and say so on the issue.
  On `stage: next` or `stage: later`, keep waiting, since the direction is still open.
- A PR with no claim is not closed, but it waits behind claimed work until the direction
  is agreed on the issue.
- If someone claimed first, they are asked whether they have started. If they have not, or
  give no answer in 3 days, the PR goes ahead and they are offered another issue.

Maintainers and reviewers are not always available. A late reply only means nobody has
seen it yet, and it does not change your place in the queue.

These steps do not apply to maintainers, or to someone fixing an issue they filed
themselves. That PR can still be declined if the direction is wrong.

1. Branch from `main` (or fork, then branch). Without write access, fork first:

```bash
gh repo fork ahmadrosid/nakama --clone
git checkout -b fix/940-profile-tool-scope
```

Branch names here read `type/short-slug`, with the issue number when there is one.

2. One concern per PR. Match the code around you instead of introducing a new pattern, and add a test that fails without your change.

3. Run the checks before you push. All three are local, and none needs an account:

```bash
bun run check   # Biome via Ultracite; `bun run fix` applies what it can
bun run test    # every workspace, and what CI runs
bun run knip    # unused files, exports and dependencies
```

4. Push and open a PR:

```bash
git push -u origin HEAD
gh pr create
```

Put `Fixes #123` in the body so the issue closes on merge. CI checks that a PR references an issue at all, because the issue thread is where direction gets settled and hearing "we are not doing that" there is much cheaper than hearing it after the code exists. `part of #123` counts when the PR does not close the issue. A change with genuinely no issue, such as a typo or a release, takes the `no-issue` label instead.

5. PR body uses the ADHD PR format in [`.agents/skills/adhd-pr-description/SKILL.md`](./.agents/skills/adhd-pr-description/SKILL.md): outcome lead, Before/After, Why safe (≤3), residual risk, tight test plan. Agents opening PRs via `ce-commit-push-pr` must follow that skill.

Show the evidence: numbers for a behavior change, a before and after screenshot for anything visual, a short GIF for a flow with several steps. Capture the "before" first, since it is gone once the fix lands.

**A PR that changes the UI must include visual proof.** This applies to any change in `apps/web`, the desktop app, or anything else a user sees. Attach a screenshot for a static change, or a short video or GIF for a flow, a hover, or an animation. Show the changed screen in the real app, not only in a test. A UI PR without proof waits until the author adds it. To upload an image to the PR body, run `gh pr edit <number> --attach <image-path>`.

6. CI must pass before merge, and green CI is not the same as reviewed. Reviews here arrive as plain comments rather than a formal approval, so read the thread instead of the badge. Answer every point, including the ones you disagree with, and push follow-up commits to the same branch rather than force-pushing, so the comments stay attached to the diff.

Do not rewrite `AGENTS.md`, `README.md`, or `ARCHITECTURE.md` unless the change is specifically about those files.

### When work goes quiet

A PR or an assignment that nobody is moving still blocks the people who would
have picked it up. Two limits keep work from sitting:

- **A reviewed PR with no reply for 7 days gets the `stale` label.** A reply is a
  comment or a commit from the author. Once the label is on, anyone may continue
  the work: open a new PR that builds on the original branch, or rebases it, and
  link the old one. The original author keeps the credit, through their own
  commits or a `Co-authored-by` trailer when the history is squashed. An author
  who comes back before someone else has started only needs to say so on the PR,
  and the label comes off.
- **An assigned issue with no PR after 7 days is unassigned.** It then shows up
  again in the unassigned searches above. If you need longer, say so on the issue
  before the week is up. If you lost it anyway, comment to be assigned again.

A PR that is waiting for a review is not stale. The 7 days start when a reviewer
has commented.

A daily workflow, `.github/workflows/stale.yml`, applies both limits and leaves a
comment when it does. It skips a PR whose latest review is an approval, because
an approval asks for nothing. It only releases issues labelled `stage: now`, and
never the repository owner's own assignments.

## Code style and checks

Lint with `bun lint` (`.oxlintrc.json`), format with `bun fmt` (`.oxfmtrc.json`). Biome (`biome.jsonc`) checks the rules `bun lint` does not have, CSS, and import order. Both commands run the Bun canary that `package.json` pins, with any Bun you have installed.

```bash
bun run check:ci  # every check CI runs: bun lint, bun fmt --check, biome check
bun run fix       # fix what can be fixed
bun run knip      # unused files, dependencies, and exports
```

Husky formats and lints staged files in `.husky/pre-commit` and re-stages them, so a commit can rewrite your files. Fix issues locally before pushing. CI fails on Knip findings (`bun run knip`).

### Guardrails

Each rule in `tools/oxlint/guardrails` stops a mistake that shipped before. When you fix a bug, ask if a type, a rule or a structural test can stop the next one like it.

- **Old findings** are in `oxlint-suppressions.json`. CI fails if a rule's count grows. When you fix one, run `bun lint --prune-suppressions`; the commit hook does this for staged files.
- **A new rule** needs a good and a bad sample in its `index.test.ts`.
- **A new route** is checked by `route-access.test.ts`. If it must be public or open to members, add it to the list there.
- **A new table** is checked by `schema-invariants.test.ts`. Deletes and agent moves must include its rows.
- **A `fix` PR** must change a test. If no test can show the bug, add the `no-test` label.

## Testing

```bash
bun run test                      # every workspace, the same command CI runs
bun test path/to/file.test.ts     # one file, while you iterate
```

Assert behavior (outputs, status codes, side effects), not prompt text, description strings, or exact error copy.

### LLM cassette tests (MSW)

Live provider tests record one real HTTP exchange, commit the cassette, then replay offline. Helper: `apps/server/src/testing/llm-msw-cassette.ts` (`withMswCassette`).

- Name live tests `*.llm.test.ts`
- Cassettes: `apps/server/src/testing/cassettes/`
- Default: replay when a cassette exists (`LLM_VCR_MODE` unset means `auto` locally, `replay` in CI)
- Re-record (needs a provider API key):

```bash
bun test path/to/foo.llm.test.ts
LLM_VCR_MODE=record bun test path/to/foo.llm.test.ts
```

## Docs contributions

User docs live in `docs/website/content/docs/` (MDX). The audience is operators and chat users, so prefer why / value / how to use, and keep contributor internals in this file or `AGENTS.md` unless the page is explicitly for integrators.

When adding or changing a page:

1. Edit or add MDX under `docs/website/content/docs/`
2. Register the page in `docs/website/content/docs/meta.json`
3. Cross-link from the hub `docs/website/content/docs/docs.mdx`
4. Screenshots go in `docs/website/public/screenshots/` (`![alt](/screenshots/foo.png)`); capture scripts in `docs/website/scripts/`
5. Verify: `bun run build:docs`

## Repo layout

| Path | Purpose |
|---|---|
| `apps/server` | Hono HTTP API, agent service, tool playground, workers control |
| `apps/web` | React dashboard |
| `apps/cli` | Terminal chat client |
| `apps/platform/telegram` | Telegram channel worker |
| `apps/platform/whatsapp` | WhatsApp channel worker |
| `apps/platform/discord` | Discord channel worker |
| `apps/platform/automation` | Automation worker |
| `packages/core` | Soul, tools, skills, contracts |
| `packages/agent` | Chat loop, prompts, compaction |
| `packages/db` | SQLite schema and adapters |
| `packages/client` | HTTP + SSE client (`X-Org-Id`, auth) |
| `docs/website` | User-facing docs site (MDX) |

Workspaces: `apps/*`, `apps/platform/*`, `packages/*`.
