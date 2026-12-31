---
name: create-plugin
description: Draft or build a custom Nakama plugin with actions, a dashboard page, skills, workers, and migrations. Use when the user asks to create or change a plugin.
---

Create a local draft for human review. Never install or enable the plugin yourself.

## Flow

Do these steps in order. After the user answers the questions, do steps 2 to 5 in the same turn. Do not stop to report progress.

1. **Ask once.** Call `ask_user_question` one time, then stop and wait. Ask only what the request does not answer, at most five questions, two to four choices each, `allowCustomAnswer: true`:
   - **Actions:** what each action does and its inputs.
   - **Access:** every member, or admins only.
   - **Effect:** read only, or saves, sends, or deletes data.
   - **Page:** what it shows and which buttons it has, or no page.
   - **Outside services:** which API it calls. Plugins have no secret store, so a key needs an admin-only `save_settings` action with `exposeAsTool: false` that stores it under `dataDir`.

   When the user gives a design (a picture, HTML, or a link), read `references/user-design.md` now: the page follows the design. Do not offer the Nakama style instead.

   If the request answers all of them, ask one question: show the plan (plugin ID, actions with access and effect, page, data) with the choices "Build it" and "Change something". Do not ask a second round. When an answer leaves a detail open, choose the simple option and say so in the final report. If `ask_user_question` is not available, ask in one plain message.
2. **Scaffold.** Run from the profile workspace (bash cwd):

   ```sh
   bun <skill directory>/scripts/new-plugin.mjs <plugin-id> "<Plugin Name>" <action-key>
   ```

   When the page fits a layout, add its flag in place of `<action-key>`. Use one layout:

   | Flag | Page | Use for |
   |---|---|---|
   | `--data` | Filter, status, table, one edit dialog | Records people scan and compare: contacts, orders, tickets |
   | `--board` | Columns of cards, drag and drop, one edit dialog | Work that moves through stages: tasks, deals, hiring |
   | `--sheet` | Spreadsheet that fills the page, like the built-in Data View | "Like Google Sheets", or the user decides the columns |
   | `--detail` | List beside the open record, one edit dialog | Records people read: notes, messages, reports |
   | `--dashboard` | Key numbers, one chart, a table | Numbers that change over time |
   | `--feed` | Events grouped by day, with status | Logs, runs, alerts, activity |
   | `--settings` | Rows with one control each, one Save | Options and API keys |

   With `--data`, `--board`, or `--detail`, add `--record=<singular>` with the user's word for one record: `--record=task`, or `--record=person/people` for an irregular plural. The script uses it for the actions (`list_tasks`, `save_task`, `delete_task`), files, table, and page text, so do not rename them later.

   For one input and one result, use `<action-key>`. When nothing fits, take the layout with the closest data. For a page that needs two, scaffold the main one and build the rest from the page parts. When records come from an outside source, change the list action to fetch them; remove the migration if nothing is stored.

   Add `--charts` to any other layout when the page shows charts (`--dashboard` has them). It adds `src/charts.jsx` with `LineChart`, `BarChart`, and `PieChart`; the script prints how to use them. Do not read, edit, or replace the charts, board, sheet, or parts files, and do not draw charts yourself.
3. **Edit.** Replace the example action, page, descriptions, and input schemas with the real ones. A new field goes in the migration, the save action, its input schema, the dialog, and the page; a text field also goes in the search of the list action and the page filter. Keep `name` as the key of the title field; change only its label. Add nothing the user did not ask for. Use relative paths such as `plugin-drafts/<plugin-id>/src/ui.jsx` in every file tool. The scaffolded files follow the rules below, so change only what the plugin needs; do not re-read files that the script just wrote unless you need their exact text for an edit.
4. **Build and check.**

   ```sh
   bun <skill directory>/scripts/build-plugin.mjs <plugin-id>
   ```

   Add `--design` only when the page follows a design from the user; it skips the style checks.

   It checks the manifest with the host's rules, bundles every `src/<name>.js` to its manifest entry and `src/ui.jsx` to `ui/app.js`, and lints the page style. It lists every problem at once: fix all of them, then run it again.
5. **Hand off.** When the build passes, call `submit_plugin_draft` with the draft ID. When the user attached a logo for the plugin, add `useAttachedLogo: true` (see Logo). If it fails, fix the reported problem, build, and call it again. Then report in one or two lines: what the plugin does, that the draft is not installed, and any choice you made for the user. An admin reviews the files, installs, enables, and gives profiles access from the card. Installed plugins have full server and browser privileges.

To change an installed plugin, read `references/change-installed.md` first. For plugin skills, a SQLite database, or workers, read `references/skills-database-workers.md`.

## Limits

- Write only under `plugin-drafts/<plugin-id>/`. Use a stable lowercase slug. Do not use an official plugin ID (workflows, supermemory, data-view, google-meet).
- If `bun --version` fails, report it. Do not install dependencies or tools. `package.json` must have no `dependencies`, `optionalDependencies`, or `peerDependencies`; bundle libraries into the output.
- Do not run package scripts, import actions, load the page, run workers or migrations, or call install APIs. Do not write a test page or script, and do not open a browser: when the build passes, submit. A build proves only that the code compiles.
- Do not read the skill's scripts or templates; their output says what to do.
- If you delegate to a coding agent, ask for local-only drafting: no repository edits, push, PR, publish, or install.

## Manifest

`access: "admin"` for admin-only actions; `effect: "write"` for actions that change data; `exposeAsTool: true` lets profiles call the action in chat. Input schemas take only: `type`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `minLength`, `maxLength`, `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `minItems`, `maxItems`. No `description`, `default`, `title`, or `format`: describe inputs in the action description and apply defaults in `run`.

## Logo

A plugin without a logo gets a standard icon. Do not ask for a logo and do not draw one unless the user wants it.

- **The user attached an image as the logo:** call `submit_plugin_draft` with `useAttachedLogo: true`. It copies the newest image the user attached into the draft and sets `icon`. You cannot copy it yourself. If a newer attached image is not the logo, ask the user to attach the logo again.
- **The user wants you to draw one, or gave SVG code:** write it to `plugin-drafts/<plugin-id>/logo.svg` with a square `viewBox`, and set `"icon": "logo.svg"` in the manifest.
- **The image is already a file in the workspace:** copy it beside `nakama.plugin.json` or into `assets/` in the draft, and set `icon` to its path there.

An icon file is PNG, JPEG, WebP, or SVG, at most 1 MB, and square looks best. It shows as small as 16px. When you set an icon file yourself, set `minNakamaVersion` to at least `0.4.90`.

## Actions

When an action scrapes HTML, decode entities (`&amp;`, `&#39;`, `&quot;`) in every text it saves.

Export `async function run(input, context)`. `context` has `orgId`, `pluginId`, `pluginVersion`, `actionKey`, `actor`, `invocationId`, `dataDir`, and `databasePath`; tool calls also get `profileId`, `sessionId`, and `workspaceRoot`. Write files under `context.dataDir`. For SQLite use `context.databasePath`, parameterized queries, and close the database in `finally`. Never take organization, role, or storage paths from input.

Host calls, one at a time: `await context.host({op:"profiles"})`, `{op:"tools",agentId}`, `{op:"execute_tool",agentId,name,input}`, `{op:"summarize",agentId,prompt,bag}`. The host checks profile access. An action can run another plugin's assigned tool, one level deep: an action started that way cannot run plugin tools or `sub_agent`, and gets the calling plugin's id in `context.callerPluginId`. Workflows tools are never available. Summaries have no tools.

## Page

When the user gave a design, `references/user-design.md` wins over the page parts and the style rules below. To put its Google Fonts inside the plugin:

```sh
bun <skill directory>/scripts/add-fonts.mjs <plugin-id> "<fonts.googleapis.com link>"
```

Keep the template's structure: the JSX pragma lines, module-level `let React;`, `React = ctx.React;` in `apply`, `ctx.styles(css)`, one `ctx.slots.register("page", Page)`, and optional `tool:<actionKey>` renderers (they get `action`, `input`, `result`, `status`). Call actions with `await ctx.host.call(actionKey, input)`. Clean up effects.

`ctx.ui` gives: `Button` (variants `default`, `outline`, `ghost`, `secondary`, `destructive`, `link`; `size="sm"` in rows), `Input`, `Textarea`, `FormField`, `Select` parts, `Switch`, `Checkbox`, `Card` parts, `Dialog` parts, `ConfirmDialog`, `DropdownMenu` parts, `Tooltip`, `Spinner`, `Table` parts, and `CodeBlock`. There is no `toast()` or `cn()`. Open `src/nakama-plugin.d.ts` only to look up the props of a component the template does not use.

`createParts(ctx)` from `src/parts.jsx` gives the parts of Nakama's own pages. Use them before you write CSS:

- `Section` (`title`, `actions`): a small title above a list, table, or card. Skip it when the page has one block.
- `List` with `Row` (`title`, `detail`, `icon`, `end`, `onClick`, `selected`): `end` holds a `Badge`, time, or control.
- `Badge` (`tone`: `neutral`, `good`, `warning`, `bad`): a status only, one or two words.
- `Stats` with two to four `Stat` (`label`, `value`, `detail`).
- `Empty` (`action`, `icon`), `Problem` (`onRetry`), and `Loaded` (`state`), which shows loading, the error, then `children(data)`.
- `useAction(key, input)`: runs a read action on open; returns `data`, `error`, `loading`, `reload`.
- `Icon` (`name`): `add`, `back`, `bot`, `calendar`, `check`, `clock`, `close`, `database`, `delete`, `download`, `edit`, `file`, `link`, `mail`, `message`, `more`, `play`, `refresh`, `search`, `user`, `warning`. Do not draw other icons.

Which one: `Table` when people compare fields across records, `List` when each record is a name and a status, `Card` for one chart or one record. Never put a card or table inside a card.

Boards: the columns are `STATUSES` in `src/<record>-dialog.jsx`; keep the enum in the manifest and the default in the save action and the migration the same. A card shows the title and at most three short facts, such as assignee and due date, each a `<span>` in `plugin-board-meta` with no separator. Do not repeat the column name on the card.

Sheets work as scaffolded. Change only three things: the plugin description, the first columns in the migration (any unique `id`, such as `d` for a fourth one), and the start of the `read_sheet` and `save_cells` descriptions, which must say what the sheet holds, such as "Office expenses." Agents in chat see only those descriptions. The page needs no header button, filter, or dialog, and the table rules below do not apply. What the user gets:

- Column letters, row numbers, and a formula bar. Row 1 holds the column names and stays in view.
- Select a cell and type; Enter or a double click edits its text. Arrows, Tab, and Enter move; Escape cancels; Delete clears. A block copied from a spreadsheet can be pasted.
- A value in an empty row adds the row. "Add column" adds a column, an edit in row 1 renames one, and the "…" menu deletes the selected row or column.
- Agents read the sheet, set cells, and add rows (`read_sheet`, `save_cells`). They cannot delete rows, or add, rename, or delete columns.
- Cells are text of one line, without formulas. The sheet holds 500 rows and 20 columns.

For fixed columns with a type, use `--data` instead.

Dates: `Input type="date"`, stored as `YYYY-MM-DD` text. Check that format in `run`, because agents also send it. Show it with the template's `formatDate`, which keeps the local day. For open work, `isOverdue(day)` from `src/parts.jsx` tells if it is late; show that date with `plugin-overdue`. There is no list of organization members; use a text field for a person.

Style rules (`build-plugin.mjs` checks most of them):

- A plain work tool, not a landing page: no hero blocks, taglines, all-caps labels, or shadows. The host shows `pageLabel` as the title and pads the page; do not repeat it.
- One clear label per control. No helper text unless a mistake would cause harm. `aria-label` on inputs without a label and on icon-only buttons.
- CSS goes in `src/ui.css`, nested under `[data-plugin-id="<plugin-id>"]`. Tailwind does not work. Use only the template tokens (`--n-space-1/2/3/4/6`, `--n-text-xs/sm/base/lg/xl`, `--n-weight-medium/semibold`, `--n-radius`, `--n-radius-sm`, `--n-font-mono`) and host colors: `--background`, `--foreground`, `--card`, `--muted`, `--muted-foreground`, `--border`, `--primary`, `--primary-foreground`, `--destructive`, `--n-positive`, `--ring`.
- Page buttons go in `renderHeaderActions(...)`: one `default` button at most, with an `Icon`; the others are `outline`.
- Space: `plugin-page` puts 24px between blocks. Wrap a toolbar and its table in `plugin-group` for 12px. Add no other margins.
- Build the page around the one decision the user makes on it; put what decides it first. Cut sections that are there only because pages usually have them.
- One accent: `--primary` marks the main action and the main series only.
- Show real numbers only. No made-up deltas, sample rows, or filler names.
- States: use `Loaded`, `Empty`, and `Problem`. An empty state is one sentence, plus the one `Button` that fixes it.
- The page also opens in a 360px side panel: wrap with `flex-wrap` or `repeat(auto-fit, minmax(100px, 1fr))`, no fixed widths.
- Tables: at most six columns, the most useful one after the name. Less useful columns get `plugin-optional`; dates and numbers `plugin-number`; the name cell `plugin-strong`; short text cells `plugin-nowrap`. A name that can be long (titles, URLs) also gets `plugin-clamp`. Show at most 25 rows; let the filter find the rest. Show due or overdue work as a column.
- Width: the page fills the width the host gives it. Only a page that is a short form takes `plugin-page-narrow`.
- Dashboards: only stats and charts that help that decision. Charts come from `src/charts.jsx`, each in a `Card` whose `CardTitle` is the question it answers ("Average price per run"), not "Overview". Put small charts side by side with `repeat(auto-fit, minmax(320px, 1fr))`. Pass a `format` for money and percent. If one sentence answers the question better, write the sentence.
- Table columns come from that decision, with the deciding field right after the name.
- Records: the name cell is a `Button variant="link"` with `plugin-row-link` that opens one `Dialog` for create, edit, and delete. No button columns. Delete is a `destructive` button with `plugin-footer-start`, confirmed with `ConfirmDialog`. The create button (`New <thing>`) goes in the header. One filter in `plugin-toolbar`, no Search button. Every `DialogContent` gets `data-plugin-id={ctx.pluginId}`.
- Tool renderers show a result as text, a short list, or a small table, not raw JSON.
- Without a design from the user, these rules win: if a wish breaks them, follow the rules and say in one line what you did not apply. "Nicer" means these rules with more care, not more decoration.
