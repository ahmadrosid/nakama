<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/nakama-logo-white.svg" />
    <img alt="Nakama logo" src="assets/nakama-logo.svg" width="220" />
  </picture>
</p>

<p align="center">
  <a href="https://github.com/ahmadrosid/nakama/releases"><img src="https://img.shields.io/github/v/release/ahmadrosid/nakama?display_name=tag&sort=semver" alt="Latest release"></a>
  <a href="https://github.com/ahmadrosid/nakama/graphs/contributors"><img src="https://img.shields.io/github/contributors/ahmadrosid/nakama?style=flat-square" alt="Contributors"></a>
  <a href="https://github.com/ahmadrosid/nakama/pkgs/container/nakama"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fgithub.com%2Fipitio%2Fbackage%2Fraw%2Findex%2Fahmadrosid%2Fnakama%2Fnakama.json&query=%24.downloads&label=pulls&logo=docker&logoColor=white&style=flat-square" alt="Container pulls"></a>
  <a href="https://discord.gg/wG6FY4cKRx"><img src="https://img.shields.io/badge/Discord-5865F2?style=flat-square&logo=discord&logoColor=white" alt="Discord"></a>
</p>

<p align="center">
  <a href="https://trendshift.io/repositories/109713?utm_source=repository-badge&amp;utm_medium=badge&amp;utm_campaign=badge-repository-109713" target="_blank" rel="noopener noreferrer"><img src="https://trendshift.io/api/badge/repositories/109713" alt="ahmadrosid%2Fnakama | Trendshift" width="250" height="55"/></a>
</p>

<p align="center">
  <sub>Sponsors</sub><br />
  <a href="https://netra.sh">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="assets/netra-logo-white.svg" />
      <img src="assets/netra-logo.svg" alt="Netra" height="28" />
    </picture>
  </a><br />
</p>

# Nakama

[Documentation](https://ahmadrosid.github.io/nakama/) · [Managed hosting](https://getnakama.cloud/)

> Your next hire will still be human.
> Nakama runs the agents. Your team keeps the important work.

Nakama is an AI agent platform for your team. You chat in a dashboard that feels like ChatGPT. Behind that, each agent can use tools, skills, memory, and channels (Telegram, WhatsApp, Discord, and Slack) — with its own identity and permissions.

It was built for teams from day one: one server, many orgs, invites and roles, agents isolated from each other. Set it up with managed cloud or one Docker container.

Coming from [OpenClaw](https://github.com/openclaw/openclaw) or [Hermes Agent](https://github.com/nousresearch/hermes-agent)? Same class of capability, without the setup maze, and not limited to one operator on one machine.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/chat-dark.png" />
  <img alt="Nakama dashboard: start a chat with an agent, with the agent rail, navigation, and recent chats on the left" src="assets/screenshots/chat-light.png" />
</picture>

Pick an agent from the rail on the left and start a chat. Every agent has its own prompt files, tools, skills, and memory.

| Agent | Control center |
|---|---|
| <img alt="Agent page with the system prompt, SOUL, STYLE, INSTRUCTIONS and MEMORY files, and tabs for channels, tools, MCP and skills" src="assets/screenshots/agent.png" /> | <img alt="Control center with workspace settings, AI providers, tools, skills, MCP, plugins and integrations" src="assets/screenshots/control-center.png" /> |

Open [ARCHITECTURE.md](./ARCHITECTURE.md) for the system design.
Open the [docs site](https://ahmadrosid.github.io/nakama/) for the full guide.

## Desktop downloads

macOS downloads are available in [desktop releases](https://github.com/ahmadrosid/nakama/releases?q=desktop-v). Windows has no published installation link here yet; unsigned MSIX files in older releases are Partner Center uploads, not installable downloads. See [Windows installation](apps/desktop/README.md#windows-installation) for availability and alternatives.

## Quick start

Installing with Claude Code, Codex, Cursor, or OpenCode? Paste a prompt from [Install with an AI agent](https://ahmadrosid.github.io/nakama/quickstart#install-with-an-ai-agent).

### Managed hosting

Use [Nakama Cloud](https://getnakama.cloud/) to try Nakama with the least work.

1. Create an account.
2. Provision an instance.
3. Complete the first-time setup wizard in the browser.

You do not need Bun, Docker, or a VPS.

### Run locally

You need [Bun](https://bun.sh).

```bash
# Install dependencies
bun install

# Start the web (starts the server automatically if needed)
bun run dev:web
```

Open the web dashboard: http://localhost:3003

Or start the server alone:

```bash
bun run dev:server
```

### Run with PM2

For a bare host, you need [Bun](https://bun.sh) and [Node.js](https://nodejs.org) 22.12 or later. PM2 and the web build run on Node.

1. Install PM2, build Nakama, and copy the example config:

   ```bash
   npm install --global pm2
   bun install
   bun run build
   cp ecosystem.config.cjs.example ecosystem.config.cjs
   ```

2. In `ecosystem.config.cjs`, set `cwd`, `script`, `NAKAMA_SECRETS_KEY`, and `NAKAMA_WEB_PUBLIC_URL`. Keep a copy of `NAKAMA_SECRETS_KEY`: secrets saved in Settings need it, and backups do not include it.
3. Start Nakama and set it to start after a reboot:

   ```bash
   pm2 start ecosystem.config.cjs
   pm2 startup
   pm2 save
   ```

4. Run the startup command that PM2 prints to enable the system service.

The dashboard and API listen on `http://127.0.0.1:4310`. Put an HTTPS proxy in front for `NAKAMA_WEB_PUBLIC_URL`. After an update, run `bun run build` again, then `pm2 restart nakama`.

### Docker

You can also run Nakama with Docker. It runs as one container and needs about
200 MB idle, so 1 vCPU and 1 GB is enough for the server on its own. See
[Requirements](https://ahmadrosid.github.io/nakama/docker#requirements) before
enabling channel workers.

**On a server, use Compose.** It pins the version, keeps a daily encrypted backup, and can turn on the Update button in Settings. Set `NAKAMA_VERSION` to the [latest release](https://github.com/ahmadrosid/nakama/releases/latest) and put an HTTPS proxy in front ([Deployment hardening](https://ahmadrosid.github.io/nakama/deployment-hardening)).

```bash
curl -O https://raw.githubusercontent.com/ahmadrosid/nakama/main/docker-compose.yaml
umask 077
printf 'NAKAMA_SECRETS_KEY=%s\n' "$(openssl rand -base64 32)" > nakama-secrets.env
echo NAKAMA_VERSION=0.4.65 > .env
docker compose up -d
```

See [Upgrade](https://ahmadrosid.github.io/nakama/docker#upgrade).

**To try it on your own machine:**

```bash
# Pull and run the latest image
docker pull ghcr.io/ahmadrosid/nakama:latest
umask 077
printf 'NAKAMA_SECRETS_KEY=%s\n' "$(openssl rand -base64 32)" > nakama-secrets.env
docker run -d -p 127.0.0.1:4310:4310 -v nakama-data:/nakama/data --env-file nakama-secrets.env --name nakama ghcr.io/ahmadrosid/nakama:latest
```

**Build from source:**

```bash
./scripts/docker-build-run.sh
```

**Fresh start (destroys data):**

```bash
./scripts/docker-destroy.sh
./scripts/docker-build-run.sh
```

The reset script also removes every container publishing port 4310, including
unrelated containers. It does not remove the cached
`ghcr.io/ahmadrosid/nakama:latest` image. See the
[Docker reset documentation](https://ahmadrosid.github.io/nakama/docker#reset-a-local-docker-install)
for the complete cleanup scope.

Open the dashboard at http://localhost:4310.

### Integrations

Nakama connects to **Telegram**, **WhatsApp**, **Discord**, **Slack**, and
**Composio**. With Composio, you can connect to more than 1,000 external apps.
Enable them in the web app under **Integrations**.

On the first run, the server asks for a provider and an API key if none is configured.
The server saves settings to `~/.nakama/config.ini`.

The server listens on `http://127.0.0.1:4310` by default.
Interactive API docs are at `http://127.0.0.1:4310/docs`.

## License

Nakama is [MIT](./LICENSE), except for the `ee/` folders. Those are source-available under the [Elastic License 2.0](./apps/server/src/ee/LICENSE) and need a license key.

## Maintainers

<p align="center">
  <a href="https://github.com/ahmadrosid"><img src="https://images.weserv.nl/?url=github.com/ahmadrosid.png&mask=circle&w=96&h=96" width="96" alt="ahmadrosid" /></a>
  <a href="https://github.com/fajarhide"><img src="https://images.weserv.nl/?url=github.com/fajarhide.png&mask=circle&w=96&h=96" width="96" alt="fajarhide" /></a>
</p>

<p align="center">
  <a href="https://github.com/ahmadrosid">@ahmadrosid</a> and <a href="https://github.com/fajarhide">@fajarhide</a>
</p>

## Contributors

Thanks to everyone who helps make Nakama better.

<p align="center">
  <a href="https://github.com/ahmadrosid/nakama/graphs/contributors">
    <img src="https://contrib.rocks/image?repo=ahmadrosid/nakama" alt="Nakama contributors" width="812" />
  </a>
</p>

## Star History

[![Star History Chart](https://api.star-history.com/chart?repos=ahmadrosid/nakama&type=date&legend=top-left)](https://www.star-history.com/?repos=ahmadrosid%2Fnakama&type=date&legend=top-left)
