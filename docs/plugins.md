# Plugin authoring

Nakama plugins are trusted npm packages. A platform admin installs the bytes. An organization admin activates them. Plugin code runs as ordinary Bun and browser JavaScript — there is no sandbox.

## Official plugins

The **Official plugins** catalog is an allowlist shipped with Nakama. Organization admins can install these packages with one click; no npm lookup or separate platform approval is required. Third-party package installation still requires platform approval.

The shipped official catalog contains **Workflows** and **Supermemory**.
Workflows lives in `packages/plugins/workflows`; Supermemory lives in
`packages/plugins/supermemory`. Their manifests, bundled actions, UI, skills,
and migrations are copied into the same immutable release store used for npm
plugins. A package's `author` or id never makes it official.

Official catalog entries declare required host support and an optional setup action. Installation checks requirements before publishing a release. If setup fails after this install enabled the plugin, it disables the plugin while retaining its data for retry; a plugin that was already enabled is left running.

This follows the declared-dependency and reversible-effect ideas described in [DeepSeek Harness's Cordis primer](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/cordis-primer.md). Nakama uses its existing package and organization lifecycle for these guarantees.

Run `bun run --cwd packages/plugins/workflows build` after source edits and include the updated action and UI bundles in the change. Runtime images include the packages under `packages/plugins`; source development and built server entrypoints use the same catalog.

For local development, rebuild the plugin, then choose **System → Plugins → Official plugins → Reinstall**. Organization admins can reload the bundled files without manually bumping the package version. Reinstall preserves workflows, run history, and the enabled/disabled state. It creates an immutable development release for changed content and switches only the active organization; other organizations keep their selected code. Unchanged content reuses its development release. If an update or migration fails, the plugin remains disabled with its previous data available for recovery.

### Supermemory

`packages/plugins/supermemory` is the official explicit-memory and text-knowledge plugin. Rebuild with `bun run --cwd packages/plugins/supermemory build` and include the action, UI, and worker bundles. It requires the profile host capability and plugin-worker support. Enabling it starts an organization-scoped worker that downloads and verifies Supermemory server 0.0.8. The plugin page reports startup progress or an actionable error until authenticated readiness succeeds.

The API target for initial contract verification is **Supermemory server 0.0.8**, with `OPENAI_MODEL=gpt-5.1`, `SUPERMEMORY_EMBEDDING_PROVIDER=openai`, `SUPERMEMORY_EMBEDDING_MODEL=text-embedding-3-small`, and `SUPERMEMORY_EMBEDDING_DIMENSIONS=1536`. The managed worker reuses Nakama’s selected API-key provider or local OpenAI-compatible provider, and defaults to local embeddings. Subscription sign-ins such as ChatGPT are not API keys; select a compatible provider in Nakama Settings and restart the worker when needed. Existing external connections remain external. Live upstream-server verification remains a release gate; the deterministic tests exercise documented HTTP responses and must not be described as a live-server compatibility proof.

The plugin derives distinct memory/knowledge container tags from its persisted namespace, organization and validated profile. Tools use host profile context; the page passes `agentId`. It uses `/v4/memories` for explicit facts, memory-only `/v4/search`, and document-only `/v3/search` for knowledge. Search hits must match local receipts and the metadata written by this installation. Failed remote removal leaves a local tombstone, immediately excluding the item from plugin recall.

Each save requires a stable `submissionKey`. Receipts reserve it under a SQLite uniqueness constraint before HTTP; changing content under the same key fails. Documents use a deterministic `customId`; unresolved memories reconcile with a scoped metadata-filtered list. No ambiguous write is automatically replayed. A process interrupted during submission becomes unknown after 30 seconds.

Connection settings live in an atomic, owner-only `connection.json` under the plugin data directory. Redacted reads never return tokens. Settings updates and receipt reservations share the database write lock, without holding it during HTTP. The host restores files with owner-only permissions, which the plugin rechecks on use. Same-org backups preserve the namespace; a different-org dataset fails closed. Full backups contain credentials and need appropriate protection. External Supermemory data needs its own backup. Managed server data lives under the organization’s plugin data directory. Nakama stops plugin workers during export and resumes them afterwards; restored plugins stay disabled. Re-downloadable worker caches are excluded, and normal export/import size limits still apply.

## Marketplace

The Marketplace page lists agents and plugins that other Nakama users shared.
The catalog lives on Nakama Cloud (`withnakama.com`; set
`NAKAMA_MARKETPLACE_URL` to read another catalog). Every listing is reviewed
before it appears, and everything is free to install.

- A plugin listing names an npm package at one exact version with its
  integrity hash. Installing it is the same as installing that package from
  npm, pinned to the reviewed tarball, so it needs a platform admin. The
  plugin is added turned off.
- An agent listing is a profile pack. Any org member can install one; it
  becomes their own agent. Nakama installs the pack only when its SHA-256
  matches the listing, and refuses a pack that carries `MEMORY.md` or custom
  tool code. Tools, skills, MCP servers, and connectors are matched by name,
  and the install preview lists the ones the workspace lacks.

To publish a plugin, release it on npm (see [Build and publish](#build-and-publish))
and submit the package name and version at `withnakama.com/marketplace/submit`.
To publish an agent, open it, choose Export, then **Publish to marketplace**:
this downloads a pack without memory, knowledge base files or custom tools and
opens the submit page.

## Plugin workers

Declare supervised Bun entrypoints in the manifest:

```json
{
  "workers": [
    { "key": "indexer", "name": "Document indexer", "entry": "workers/indexer.js", "useHostLlm": true }
  ]
}
```

Bundle each entry and include `workers/` in the npm package’s `files`. Up to eight workers can be declared per plugin. Entries must be relative JavaScript paths within the approved release; installation verifies that they exist.

Enabling starts each worker through PM2. Disabling stops and unregisters it before completing. If a step of disabling fails, the plugin stays in `disabling` with the error, admission stays closed, and turning it off again finishes the cleanup; a restart also finishes it. Updating a disabled plugin selects the next release’s entries on enable. Uninstall retains worker data; deleting retained plugin data removes it. Startup restores registrations from enabled installations and honors a manually stopped worker’s saved desired state. Stale processes from disabled or removed installations are removed.

Workers receive `NAKAMA_ORG_ID`, `NAKAMA_PLUGIN_ID`, `NAKAMA_PLUGIN_VERSION`, `NAKAMA_PLUGIN_DATA_DIR`, and `NAKAMA_WORKER_DATA_DIR`. The working directory is the organization’s plugin data directory. Keep durable state there, never under the immutable release directory. Reserve `workers/<key>/cache/` for disposable downloads; exports exclude it.

With `useHostLlm: true`, the host writes the active provider’s type, API key, base URL, and model to an owner-only `llm.json` in the worker directory on each start. It contains no subscription OAuth tokens. Workers are trusted plugin code, with the same server privileges as plugin actions. Handle SIGINT/SIGTERM and close child processes and database files promptly.

`GET /v1/workers/plugins` lists workers for the active organization. Organization admins and platform admins can use the existing worker control/log endpoints for those returned names. The Workers page exposes the same controls.

## Local drafts from agents

The bundled `create-plugin` skill writes a draft beneath the profile
workspace's `plugin-drafts/<pluginId>/` directory. Super Nakama has the skill by
default; any other profile gets it only when an admin assigns it. It keeps sources in `src/`
alongside built actions, UI, skills, workers, and migrations. Direct `bun build`
commands compile the draft; the agent does not install it or execute its actions.
Host shell access is unsandboxed, including during drafting.

The skill ships `scripts/new-plugin.mjs` and a `template/` folder. The agent runs
`bun <skill dir>/scripts/new-plugin.mjs <id> "<Name>" <action>` from its
workspace to scaffold and build a new draft: one action, an example page
(`src/ui.jsx`, `src/ui.css`), and a chat card for the action. The skill also
teaches the page style (host `ctx.ui` components, scoped CSS, host color
variables). `ensureBundledSkillFiles` copies
those assets into the installed skill folder on every start.

A draft lives only in the workspace of the agent that built it. To change an
installed plugin, the skill has the agent start from the newest release under
`<config dir>/plugins/<pluginId>/`, which keeps `src/` and the migrations, unless
its own draft is already at that version or newer.

When the draft builds, the agent calls `submit_plugin_draft`. Super Nakama always
has the tool; any other profile has it only while `create-plugin` is assigned,
and gets none of Super Nakama's other tools. The tool runs
`PluginService.describeLocalPlugin`, which validates the draft without the
platform-admin check, and returns `type: "plugin_draft_ready"`. The web chat
renders that result as `PluginDraftCard`. The card reads its state from the org
plugin list and plugin agent access.

A platform admin chooses **System → Plugins → Install from folder**, selects
the agent that built the draft, and enters the draft ID. Preview shows the
effective development version, digest, and files grouped by what runs. Open
files to review the source and executable output, then confirm installation.
Install does not require opening every file.

Local review and installation use explicit organization/profile/draft IDs,
never caller-supplied absolute paths. Only server-local drafts from a profile in that
organization are accepted. Symlinks, hard links, special files, oversized trees,
runtime dependencies, and official plugin IDs are rejected.

The review digest includes the two manifests, sources, and all included
capability files. Installation publishes the same validated file map. Changed
files require a new preview. No generated module, worker, migration, or package
script runs during preview. File review responses contain encoded data, not
executable HTML or JavaScript.

Fresh installation selects the release for the named organization and leaves
it disabled. First enable runs migrations and starts declared workers. Reinstall
uses an immutable content-based development release and preserves the previous
enabled/disabled state after success. Failed migrations leave the old release
and database generation selected and disabled. Other organizations keep their
selected releases. New actions still need profile assignment.

Local releases show **Local**. Server-controlled provenance is stored outside
the manifest; older releases retain **legacy** provenance. Backup/restore
preserves provenance and leaves restored plugins disabled. Approved releases
remain host-wide trusted packages. Human review is not a sandbox.

## Published package layout

```text
package.json
nakama.plugin.json
actions/*.js
skills/<key>/SKILL.md
ui/app.js
ui/assets/*
migrations/*.sql
```

Publish to the npm registry. Put `nakama.plugin.json` beside `package.json`; their versions must match. Admins enter the npm package name and exact version. The npm route does not accept tags, ranges, Git URLs, local paths, other registries, or archive uploads. Use the reviewed local-draft flow above for server-local drafts.

A restricted package installs when the server has `NAKAMA_PLUGIN_NPM_TOKEN` set. The token is sent to `registry.npmjs.org` only, for preview, install and the update check. It is one token for the whole install, so use a read-only granular token limited to the plugin packages. Without it, a restricted package fails preview like a package that does not exist.

Preview records the package digest and registry SHA-512 integrity. Installation rechecks both before publishing the release.

Actions must be prebuilt, self-contained JavaScript. Declare build tools and libraries in `devDependencies` and bundle them into the output. Nonempty `dependencies`, `optionalDependencies`, and `peerDependencies` are rejected; Nakama never installs dependencies or runs package lifecycle scripts. Do not rely on `node_modules` at runtime. Nakama starts plugin children with `--no-install`.

## Export a release

`GET /v1/platform/plugins/releases/<pluginId>/<version>/export` returns a stored release as an npm tarball, for platform admins. The web app calls it from **Export** in the plugin menu. The archive holds the release files only, never organization data. A release whose bytes no longer match its stored hash is refused.

A local release is stored as `<version>+dev.<digest>`. Export writes the author's version back to `package.json` and `nakama.plugin.json`, because npm drops build metadata and the install would then fail the version check. All other files stay as stored.

The whole release is held in memory while it is packed. The release limits apply: 100 MB unpacked, 2000 files.

## Manifest

`apiVersion` is `1`. `id` is a stable slug (`notes`). `version` and `minNakamaVersion` are SemVer. Unknown API versions fail preview.

Set optional `icon` to an image file in the package, for example `"icon": "logo.png"`: PNG, JPEG, WebP, or SVG, at most 1 MB. Set `minNakamaVersion` to `0.4.90` or later, because older versions refuse an icon file. The marketplace shows this logo too. `icon` can also be an HTTPS image URL, but the web app's Content Security Policy blocks images from other hosts, so use a file. The plugin list displays the icon in a 40px square and uses a fallback if the image fails to load. Workflows and Supermemory have distinct built-in fallback icons.

Supported JSON Schema keywords on action input: `type`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `minLength`, `maxLength`, `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `minItems`, `maxItems`. Remote `$ref` and other keywords are rejected.

Action `key` values become agent tool names as `plugin_<id>__<key>` when `exposeAsTool` is true. Example: `plugin_notes__list`.

## Compatibility

Installing the same id/version/digest is idempotent. Different bytes for an existing version conflict. Updates run only while the organization plugin is disabled. A failed migration keeps the previous code and database generation selected and disabled.

## Action context

`run(input, context)` receives host-derived context only:

- `apiVersion`, `pluginId`, `pluginVersion`, `orgId`, `actionKey`
- `actor.id`, `actor.role`
- `invocationId`
- `dataDir` — organization plugin files
- `databasePath` — selected generation, when the plugin declares migrations
- `profileId`, `sessionId`, `workspaceRoot` — tool calls only
- `callerPluginId` — the plugin whose host call started this action; absent otherwise

Spoofed org, role, or path fields in input are stripped. Use `bun:sqlite` against `context.databasePath`. Write extra files under `context.dataDir`.

## Host calls

Actions can call `await context.host(request)` sequentially through the invocation's IPC channel. The host supplies organization and actor identity, checks profile access, and only executes tools assigned to the requested profile. Host work is cancelled when the action ends, times out, or is disabled. An action can run another plugin's assigned tool, one level deep: an action started by a host call cannot run plugin tools or sub-agents, and Data View does not use the person's Google account for it. The Workflows tools are never available to host calls.

Supported operations: `profiles`; `tools` with `agentId`; `execute_tool` with `agentId`, `name`, and `input`; and `summarize` with `agentId`, `prompt`, and a `bag` of step results. A summary has no tools. Requests cannot choose the organization or actor. Viewers and cross-organization profiles are rejected; Super Nakama requires an admin.

The official Workflows plugin additionally uses host operations to read its legacy data for import and inspect the existing organization SQLite tool data. Legacy import is admin-only and read-only at the source. Its plugin database records completion so reinstalling does not resurrect deleted workflows.

The official workflow run action has a five-minute execution budget; other actions retain the normal custom-tool timeout.

## Schema and migrations

List migrations in order with immutable ids. Nakama applies them to a private database generation, records checksums, then publishes the generation with the release.

## Lifecycle

Disable stops new actions and drains running calls. Uninstall keeps organization data until a separate confirmed delete. Activation and deactivation hooks are not supported.

## Managed paths

Relative to `NAKAMA_CONFIG_DIR` (default `~/.nakama`):

- Packages: `plugins/{pluginId}/{version}/`
- Organization data: `orgs/{orgId}/plugins/{pluginId}/`
- Selected SQLite: `orgs/{orgId}/plugins/{pluginId}/db/{generation}.sqlite`

Do not resolve paths from the repository working directory.

## Trust model

Platform approval is an authorization gate, not a sandbox. Installed plugin code can use the same host files and signed-in browser authority the process already has. Do not claim isolation against a malicious author.

## Manual recovery

If a package directory or selected database file is missing, the plugin stays manageable and is marked unavailable. Reinstall the same approved release, or enable after the files are restored. Backup ZIP restore leaves plugins disabled; an admin enables them again. See [Backup and restore](./website/content/docs/backup-restore.mdx) for operator steps.

## Native React pages

Plugin UI follows DeepSeek Harness's component-slot approach: Nakama imports the browser module and runs its `apply(ctx)`. The plugin registers a React component in its own `page` slot. Nakama mounts that component directly inside the dashboard with the host's React instance.

Declare the module in the manifest:

```json
"ui": { "entryModule": "ui/app.js", "assetsDir": "ui", "pageLabel": "Notes" }
```

The module must export `inject` and `apply`:

```js
export const inject = ["slots", "host"];
export function apply(ctx) {
  const React = ctx.React;
  function NotesPage() {
    const [notes, setNotes] = React.useState([]);
    React.useEffect(() => {
      let active = true;
      ctx.host.call("list", {}).then(result => {
        if (active) setNotes(result);
      }).catch(console.error);
      return () => { active = false; };
    }, []);
    return React.createElement("pre", null, JSON.stringify(notes));
  }
  ctx.slots.register("page", NotesPage);
}
```

Services must be declared in `inject`; unavailable or undeclared services fail activation:

- `slots.register("page", Component)` registers exactly one page for this plugin.
- Page components receive an optional `renderHeaderActions(children)` prop. Render its return value inside the page to place controls in the host's top navigation bar; the host owns placement and cleanup.
- `host.call(actionKey, input)` invokes this plugin's backend action. Nakama supplies authentication, CSRF, and the activation's org; plugins do not build raw API requests.
- `ui` exposes the shared `@nakama/ui` components (for example `const { Button, Input } = ctx.ui`). Declare `"ui"` in `inject`; use type-only `@nakama/ui` imports for TypeScript. The host supplies React and the component styles, so do not bundle React or the UI library into a plugin.
- `styles(css)` adds a stylesheet and removes it on unload. Scope selectors under `[data-plugin-id="your-plugin-id"]` so they do not affect the dashboard.

Every context also receives `React`, `orgId`, `pluginId`, `theme`, `signal`, and `effect(setup)`. An effect's setup must return a cleanup function. Cleanup runs on navigation, org/theme/revision changes, failed activation, or unmount. React render failures are contained by the page error boundary. Startup has a 12-second deadline.

Plugins that need shadcn-style controls must use `ctx.ui` from `packages/ui` for buttons, inputs, selects, switches, menus, and dialogs. Keep plugin CSS focused on layout; do not replace the shared control styles with broad `button` or `input` selectors. Menus and dialogs render in host portals, so layout styles scoped to the plugin page do not reach their content.

Bundle browser code as one self-contained ESM module without bundling React or React DOM. Use `ctx.React.createElement`, or compile JSX in classic mode against a local `React = ctx.React`. The official Workflows source is an example. Do not import Nakama's internal modules. Module URLs include the package version and org installation revision; keep top-level code free of side effects and register effects inside `apply`.

This replaces the pre-release HTML/iframe UI contract. Convert `entryHtml` to `entryModule` and replace bootstrap/ready messages with `inject`/`apply`. Backend actions and stored plugin data keep their existing contract. These are trusted browser modules; declared services and effect cleanup are lifecycle controls, not a JavaScript security sandbox. Supported UI slots include the plugin page and plugin-owned tool renderers; this does not introduce DeepSeek's dynamic code-authoring tools or its full runtime.

## Chat tool renderers

A plugin can register React renderers for its own actions in the same browser module as its page:

```js
ctx.slots.register("tool:run_workflow", function WorkflowCard({ action, input, result, status }) {
  return ctx.React.createElement("pre", null,
    status === "running" ? "Running…" : JSON.stringify(result, null, 2));
});
```

Use the original action key after `tool:`, not the full `plugin_<id>__<key>` tool name. Registration requires `"slots"` in `inject`. Each action accepts one renderer; duplicate or malformed registrations fail activation. The page registration remains required.

Renderers receive `action`, `input` (the tool arguments, when available), `result` (the returned tool result, when available), and `status` (`running` or `done`). These props update as the chat tool call progresses. `done` means the call ended; inspect the result for application errors. Do not execute mutations during render or mount. Use explicit controls for mutations and `ctx.host.call` for backend actions. The host enforces existing action permissions.

Chat matches tool names against the active organization's installed plugin actions, including normalized hyphens. Plugins cannot register renderers for native tools or other plugins. Only enabled plugins with a UI module are loaded; missing, disabled, failed, or unregistered renderers use the standard tool display. Startup and render failures are contained to the card.

Nakama mounts each card with the host React instance, shared `ctx.ui`, and a `data-plugin-id` wrapper. Scope styles as for plugin pages. Each mounted surface owns an activation: use component effect cleanup for polling and `ctx.effect` for activation resources. Unmounts, organization changes, theme changes, and installation revisions dispose the old activation. Historical tool results use the currently enabled release's renderer, so tolerate older result shapes.

The Workflows plugin registers `tool:run_workflow`; its card reads recorded receipts and polls its own read actions while running. Native legacy `run_workflow` messages retain the native card.

## Build and publish

Use a package manifest like this (omit unused capability directories):

```json
{
  "name": "@your-team/nakama-notes",
  "version": "1.0.0",
  "type": "module",
  "files": ["nakama.plugin.json", "actions", "skills", "ui", "migrations"]
}
```

From your plugin directory, build the actions and UI, inspect the published files, then publish:

```bash
bun install
bun run build
npm pack --dry-run
npm publish --access public
```

Include built UI assets and bundled JavaScript in the published package. In **System → Plugins**, preview `@your-team/nakama-notes` at `1.0.0`, then approve installation.


### Profile assignment and discovery

The profile Tools list groups actions by plugin. Adding a plugin assigns its currently available actions in one interaction; removing the group removes the assigned actions. Existing partial assignments remain partial until an admin adds the remaining actions. New actions introduced by a plugin update are not automatically assigned.

Chat keeps ordinary tools available immediately. Assigned plugin actions contribute only a compact name catalog to `find_tools` initially. The agent searches by plugin or action name, then receives up to five matching definitions on the next model call. Repeating a broad search loads the remaining matches. Loaded definitions stay available for the current user request and reset on the next request, in both streaming and non-streaming chat. Prior tool calls and results remain in conversation history.

Discovery cannot add unassigned actions. Execution still checks the current organization, profile assignment, actor role, and plugin lifecycle state. Discovery does not execute an action, and a newly discovered action cannot execute until the next model call. This reduces initial schema size; a turn using every action still pays for those definitions after discovery.

Operators can set `NAKAMA_PLUGIN_TOOLS_UPFRONT=1` in the server environment, then restart Nakama. Chat then sends every assigned plugin action with the first model call, and `find_tools` does not list plugin actions. Use this when profiles have few plugin actions and use several of them in one turn, or when the model calls actions before it loads them. Keep the default when tool lists are large; a profile with more than 50 plugin actions (`MAX_UPFRONT_PLUGIN_TOOLS`) stays deferred with the switch on. Assignment and execution checks do not change.

### Concurrent calls

One plugin runs at most 4 calls at the same time in an organization. All its users and actions share this limit, and the next call is refused with `busy` (HTTP 429). Operators can set `NAKAMA_PLUGIN_MAX_INVOCATIONS` to a whole number from 2 to 16 in the server environment, then restart Nakama. A higher number counts as 16, and 1 counts as 2, because an action can run a tool of its own plugin while it holds a slot. Any other value keeps 4.

Each running call is its own Bun process. In a 512 MB container, 16 calls of a small action added about 50 MB. An action that loads large libraries or files adds more, and the limit applies to each plugin separately, so measure your plugins before you raise it.
