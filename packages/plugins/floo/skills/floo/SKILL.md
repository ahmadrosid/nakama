---
name: floo
description: Use Floo to build and run production web apps from Nakama: create apps, deploy, and manage Postgres, auth, scheduled jobs, storage, env and logs through the Floo plugin tools.
---

Floo lets an agent ship and run a production web app: hosting, Postgres, sign-in for people and agents, scheduled jobs and file storage, all managed through an API. Floo offers a 7-day free trial. Docs: https://getfloo.com/docs/guides/mcp

The Floo plugin talks to the remote Floo MCP server. Its actions appear as tools named `plugin_floo__<key>` once an admin assigns them to your profile. Discover assigned tools before calling them.

- Call `list_tools` first. It returns the exact Floo tools the server exposes today, with their input schemas. Do not guess tool names or arguments.
- Call `call_tool` with one exact tool name from `list_tools` and the arguments that tool declares. Use it to create an app, deploy code, run database changes, set env/secrets, schedule jobs, and read logs.
- Treat a deploy as a write the user can see. State the app and the change before you deploy, and report the URL and log output the tool returns after.
- Never ask a user to paste a Floo API key into chat. An admin saves the key with `save_settings`; `get_settings` and `check_connection` never return it.
- If a call fails with a not-configured error, tell the user an admin must configure Floo in the plugin first. Do not invent app state, URLs, or deploy results.
