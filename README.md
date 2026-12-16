# n8n-ngrok

[![npm](https://img.shields.io/npm/v/@ngrok/n8n)](https://www.npmjs.com/package/@ngrok/n8n)

Run self-hosted [n8n](https://n8n.io) with a public [ngrok](https://ngrok.com) URL, so webhooks from
Telegram, Stripe, Slack, GitHub and others reach it. It replaces n8n's discontinued `n8n start --tunnel`.

Not an official n8n project.

```sh
npx @ngrok/n8n
```

## Contents

- [Requirements](#requirements)
- [Install](#install)
- [Choose a mode](#choose-a-mode)
- [Modes](#modes)
- [Connect accounts (Google, Slack, Microsoft, ...)](#connect-accounts-google-slack-microsoft-)
- [Secure your instance](#secure-your-instance)
- [CLI reference](#cli-reference)
- [How it works](#how-it-works)
- [Troubleshooting](#troubleshooting)
- [Development](#development)

## Requirements

- Node.js 20 or newer.
- A free [ngrok account](https://dashboard.ngrok.com/signup).
- Docker, except in [native](#native-n8n-installed-with-npm) and [tunnel-only](#tunnel-only-n8n-already-running) modes.

## Install

Run it without installing:

```sh
npx @ngrok/n8n
```

Or install the `n8n-ngrok` command:

```sh
npm install -g @ngrok/n8n
n8n-ngrok
```

On the first run it asks for your [ngrok authtoken](https://dashboard.ngrok.com/get-started/your-authtoken)
and saves it to the ngrok CLI's config file. If you already use the ngrok CLI, it finds your token there.

## Choose a mode

| Mode | Command | Needs Docker | Use it when |
|---|---|---|---|
| [Docker](#docker-default) (default) | `npx @ngrok/n8n` | Yes | You want n8n running in one command. Works with n8n 1.x, 2.x and 3.x. |
| [Native](#native-n8n-installed-with-npm) | `npx @ngrok/n8n --runtime native` | No | You installed n8n 2.x with npm (`npm install -g n8n`). |
| [Tunnel-only](#tunnel-only-n8n-already-running) | `npx @ngrok/n8n --tunnel-only` | No | n8n is already running: Docker Compose, Kubernetes, another machine. |
| [Compose](#compose-always-on) | `npx @ngrok/n8n compose` | Yes | n8n should stay online on a home server, Raspberry Pi or VPS. |

The first three run in your terminal until you press Ctrl+C. Webhooks fail while they're stopped. For
anything that must keep receiving webhooks, use Compose.

Every mode uses your ngrok account's free dev domain unless you pass `--domain`. That URL never changes,
so webhooks you register with GitHub, Stripe and others keep working across restarts.

## Modes

### Docker (default)

```sh
npx @ngrok/n8n
```

Starts n8n in Docker with its webhook URL set to your ngrok URL, then opens the tunnel. n8n listens on
`localhost:5678` only, so other machines on your network can't reach it directly.

- Your data lives in the Docker volume `n8n-ngrok-data` and survives restarts. Use `--volume` to reuse
  an existing n8n volume.
- It uses the n8n image already on your machine, and only downloads `latest` when there's none. Pin a
  version with `--n8n-version 2.50.12`.
- Pass other n8n settings (timezone, Postgres, encryption key) with `--env-file`.
- Workflows can reach services on your machine (such as Ollama) at `host.docker.internal`.
- If n8n crashes, the launcher restarts it and keeps the public URL up.
- n8n's own logs are hidden, and its last lines are shown if it fails. Pass `--verbose` to see them all.

### Native (n8n installed with npm)

```sh
npm install -g n8n@2   # if you haven't already
npx @ngrok/n8n --runtime native
```

Runs `n8n start` from your PATH with your usual `~/.n8n` data, listening on `localhost` only, with the
public URL set. Everything else works the same as Docker mode. n8n 3.x is only published as a Docker
image, so native mode covers n8n 2.x.

### Tunnel-only (n8n already running)

```sh
npx @ngrok/n8n --tunnel-only                                 # n8n on localhost:5678
npx @ngrok/n8n --tunnel-only --host 192.168.1.20 --port 8080 # n8n somewhere else
```

Opens a tunnel to an n8n you already run, without starting or changing it. n8n needs to know its public
URL, so the launcher prints the settings to add to n8n's environment:

```sh
N8N_WEBHOOK_URL=https://<your-domain>/
WEBHOOK_URL=https://<your-domain>/
N8N_PROXY_HOPS=1
```

Add them (in your `docker-compose.yml`, `.env` or service file) and restart n8n once. Your URL is
permanent, so it's a one-time change. If n8n runs in Docker on the same machine, the launcher reads its
settings and tells you whether they're already right.

### Compose (always-on)

```sh
npx @ngrok/n8n compose --dir ~/n8n
cd ~/n8n
docker compose up -d
docker compose logs -f ngrok    # first run: create your n8n owner at http://localhost:5678
```

Writes a `docker-compose.yml` and a private `.env` holding your authtoken and domain. They run n8n plus
the `ghcr.io/ngrok-samples/n8n-ngrok` tunnel container, both with `restart: unless-stopped`, so they come
back after crashes and reboots. To attach the [`webhooks-only` traffic policy](#secure-your-instance),
uncomment the line marked in the file.

Don't run another mode with the same domain at the same time. ngrok gives a domain to one agent at a
time, and the second one fails with "already serving".

### Already have n8n in Compose?

Add the tunnel as a service next to your n8n service:

```yaml
services:
  n8n:
    # ...your existing service, plus:
    environment:
      N8N_WEBHOOK_URL: https://${NGROK_DOMAIN}/
      WEBHOOK_URL: https://${NGROK_DOMAIN}/
      N8N_PROXY_HOPS: "1"

  ngrok:
    image: ghcr.io/ngrok-samples/n8n-ngrok:0.1
    restart: unless-stopped
    depends_on: [n8n]
    environment:
      NGROK_AUTHTOKEN: ${NGROK_AUTHTOKEN}
      NGROK_DOMAIN: ${NGROK_DOMAIN}
```

Put `NGROK_AUTHTOKEN` and `NGROK_DOMAIN` in your `.env`. Find your dev domain under Domains in the
[ngrok dashboard](https://dashboard.ngrok.com/domains). Then run `docker compose up -d`.

The image opens a tunnel to the service named `n8n`. If yours has another name, add
`command: ["--host", "<service name>"]`. To attach a traffic policy, add
`command: ["--traffic-policy", "webhooks-only"]`.

## Connect accounts (Google, Slack, Microsoft, ...)

Many n8n nodes connect to your accounts with a "Sign in with ..." button (OAuth). The provider sends
your browser back to n8n's public URL, and n8n only accepts it if you're logged in to n8n there.

- **Open the editor at your public URL** when you connect an account, not at `localhost`. From
  `localhost`, the sign-in ends with "Error: Unauthorized".
- In the provider's developer console, use the **OAuth Redirect URL** that n8n shows on the credential
  screen.
- On ngrok's free plan you'll see ngrok's browser warning page during sign-in. Click through.
- For Google Sheets, enable both the **Google Sheets API** and the **Google Drive API** in your Google
  Cloud project.

Once an account is connected, n8n refreshes its tokens itself. You only need the public editor while
connecting.

## Secure your instance

Like the old `--tunnel`, your whole instance is reachable at your public URL, behind n8n's login. We
strongly recommend:

1. **Turn on two-factor login** in n8n (Settings > Personal).
2. **Add authentication to your Webhook and MCP trigger nodes**, so only the callers you expect can
   trigger them.
3. **Keep the editor off the internet** with the built-in traffic policy:

   ```sh
   npx @ngrok/n8n --traffic-policy webhooks-only
   ```

   Webhooks, forms, MCP and chat stay public, and the editor and API are blocked. Connect your accounts
   first (see above), since that needs the public editor. See [policies/](policies/) for exactly what it
   allows, or pass your own YAML or JSON file instead. On ngrok's free plan, traffic policies spend your
   account credit.
4. **Keep n8n updated.** The launcher warns you when your n8n version has known security issues that
   need no login.

## CLI reference

```
n8n-ngrok [options]
n8n-ngrok compose [--dir <folder>]
```

**Mode**

| Flag | Description | Default |
|---|---|---|
| (none) | Docker mode: start n8n in Docker, then open the tunnel. | |
| `--runtime <docker\|native>` | `native` runs the n8n on your PATH instead of Docker. | `docker` |
| `--tunnel-only` | Don't start n8n. Open a tunnel to an n8n that's already running. | |
| `compose` | Write an always-on `docker-compose.yml` and `.env`. | |

**ngrok**

| Flag | Description | Default |
|---|---|---|
| `--authtoken <token>` | Your ngrok authtoken. | `NGROK_AUTHTOKEN`, then the ngrok CLI's config |
| `--domain <domain>` | The domain to use. Remembered for next time. Custom domains need a paid plan. | `NGROK_DOMAIN`, then your last `--domain`, then your free dev domain |
| `--traffic-policy <policy>` | A traffic policy file (YAML or JSON), or a built-in one: `webhooks-only`. | none |

**n8n**

| Flag | Description | Default |
|---|---|---|
| `--port <port>` | n8n's local port. | `5678` |
| `--n8n-version <tag>` | Docker mode: the n8n image tag. | `latest` (the image on disk, if present) |
| `--volume <name>` | Docker mode: the Docker volume for n8n's data. | `n8n-ngrok-data` |
| `--env-file <file>` | Docker and native modes: extra n8n settings (timezone, database, ...). | none |
| `--keep-awake` | macOS: stop the Mac from idle-sleeping while running. Closing the lid still sleeps it. | off |
| `--verbose` | Docker and native modes: show n8n's own logs. Hidden by default; the last lines are shown if n8n fails. | off |

**Tunnel-only**

| Flag | Description | Default |
|---|---|---|
| `--host <host>` | Where n8n runs. | `localhost` |
| `--wait <seconds>` | How long to wait for n8n to come up. | `10` |
| `--n8n-configured` | n8n already has the ngrok URL set; don't print the settings. | off |
| `--local-url <url>` | The editor address to show, if it differs from `--host`/`--port`. | `http://<host>:<port>` |

In the `ghcr.io/ngrok-samples/n8n-ngrok` image, the defaults are `--tunnel-only --host n8n --wait 600
--n8n-configured --local-url http://localhost:<port>`, so a Compose file only passes the flags it changes.

**Compose**

| Flag | Description | Default |
|---|---|---|
| `--dir <folder>` | Where to write `docker-compose.yml` and `.env`. Refuses to overwrite either. | current folder |

**Other**

| Flag | Description |
|---|---|
| `-h`, `--help` | Show help. |
| `-v`, `--version` | Show the version. |

**Environment variables**

| Variable | Description |
|---|---|
| `NGROK_AUTHTOKEN` | Your ngrok authtoken, if you don't pass `--authtoken`. |
| `NGROK_DOMAIN` | The domain to use, if you don't pass `--domain`. |

## How it works

When you start it in Docker or native mode, the launcher:

1. Finds your ngrok authtoken and works out your public URL.
2. Checks your traffic policy, if you passed one, so a mistake fails now instead of after n8n starts.
3. Starts n8n with `N8N_WEBHOOK_URL`, `WEBHOOK_URL` and `N8N_PROXY_HOPS` set, so trigger nodes register
   your public URL instead of `localhost`.
4. On a brand-new instance, keeps the public URL closed until you create the owner account at
   `http://localhost:5678`. Otherwise whoever reached your URL first could claim your instance.
5. Opens the tunnel and prints your public URL and a short security checklist.

While it runs, it:

- checks every few seconds that n8n still has an owner. If n8n is reset, the public URL closes until you
  create a new owner.
- restarts n8n if it crashes, keeping the public URL up.
- reconnects the tunnel if it dies without reporting it.

Every webhook lives under the same URL: `https://<your-domain>/webhook/<path>`. Add integrations as new
workflows; there's no need to run the launcher twice.

Each tunnel is tagged `n8n-ngrok/<version>` in its ngrok endpoint metadata, so ngrok can count how many
people use the launcher.

## Troubleshooting

- **"Another ngrok agent is already serving ..."**: something else is using your domain, usually an
  `ngrok http` or another n8n-ngrok, possibly on another machine with the same account. Stop it and
  rerun. Right after a previous run exits, the launcher waits up to 20 seconds for ngrok to release the
  domain.
- **"Port 5678 is already in use"**: n8n is probably already running. Attach to it with `--tunnel-only`,
  or pick another `--port`.
- **"Docker is not running"**: start Docker, or use [native](#native-n8n-installed-with-npm) or
  [tunnel-only](#tunnel-only-n8n-already-running) mode.
- **Account sign-in ends with "Error: Unauthorized"**: open the editor at your public URL, not
  `localhost`. See [Connect accounts](#connect-accounts-google-slack-microsoft-).
- **Your URL changed**: the launcher warns you. Update the webhook URL wherever you registered the old
  one (GitHub, Stripe, ...). To go back to your free dev domain after using another one, pass it with
  `--domain`; it's listed under Domains in the [ngrok dashboard](https://dashboard.ngrok.com/domains).
- **Webhooks failed while it was stopped**: Stripe and Telegram retry for a while; Slack and Twilio mostly
  don't. Use [Compose](#compose-always-on) for an always-on setup.

## Development

```sh
git clone https://github.com/ngrok-samples/n8n-ngrok && cd n8n-ngrok
npm install && npm run build
node dist/cli.js
```

- `npm run build` compiles `src/` to `dist/`.
- `npm test` runs unit tests. `node test/pack-check.mjs` installs the packed npm package into an empty
  project and runs it.
- `test/smoke.sh` (`N8N_VERSION=2.50.8 ./test/smoke.sh`) and `test/tunnel-only.sh` run end-to-end tests
  against real n8n. They need Docker and an ngrok authtoken. CI runs them for n8n 1.x, 2.x and 3.x when
  the `NGROK_AUTHTOKEN` repo secret is set.
- `test/compose.sh` runs the Compose setup end to end: crash recovery, a traffic policy, and (in CI) a
  Docker daemon restart. `test/compose-existing.sh` tests the "Already have n8n in Compose?" snippet
  above.
- `test/native.sh` tests native mode. Run it in a container with n8n 2.x from npm:
  `docker build -f test/Dockerfile.native -t n8n-ngrok-native-test . && docker run --rm -e NGROK_AUTHTOKEN n8n-ngrok-native-test`
- `prototype/` holds the research scripts behind the design (traffic policy, owner check, form/chat pages).
- To release, bump `version` in `package.json` and push a matching tag (`v0.1.2`). The release workflow
  publishes to npm with trusted publishing and pushes the `ghcr.io/ngrok-samples/n8n-ngrok` image.

## License

MIT
