# WhatsApp Bridge

Run the WhatsApp bridge with:

```sh
bun run dev:whatsapp
```

Setup flow:

1. Start the server with `bun run dev:server`
2. Open the web dashboard and go to `Integrations -> WhatsApp`
3. Save your phone number and profile
4. Copy the pairing code
5. In WhatsApp, open `Settings -> Linked Devices -> Link with phone number`
6. Enter the pairing code

Notes:

- Auth state is stored in `~/.nakama/whatsapp/auth/`
- Chat session mappings are stored in `~/.nakama/whatsapp/chat-sessions.json`
- Restart the bridge after changing the saved phone number
- `allow_anyone` (Let anyone chat with this agent) makes the number public: each number that sends a private message gets an answer and its own conversation, with no pairing or allowlist. It is off by default and does not open groups. A number admitted this way can use `/help`, `/new`, `/clear` and `/stop` only, and at most 5 of their turns run at one time.
- Groups reply to a mention of the linked number, a reply to a Nakama message, or a `/command`. Turn off `require_group_mention` in Integrations → WhatsApp to answer without a mention. `allow_unpaired_group_members` decides whether members who are not paired or allowlisted get an answer; a config without it keeps the old rule (open when the mention requirement is off). Pair in a private chat, or mention the bot and send a pairing code in the group.

Optional env: `WHATSAPP_PHONE_NUMBER`, `NAKAMA_WHATSAPP_PROFILE_ID`, `NAKAMA_SERVER_URL`.
