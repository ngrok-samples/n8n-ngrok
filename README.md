# n8n-ngrok

[![npm](https://img.shields.io/npm/v/@ngrok/n8n)](https://www.npmjs.com/package/@ngrok/n8n)

One command to run [n8n](https://n8n.io) with a public [ngrok](https://ngrok.com) URL, so webhooks from
Telegram, Stripe, Slack, GitHub and others reach your self-hosted n8n. It replaces n8n's discontinued
`n8n start --tunnel`.

Not an official n8n project.

## Quick start

Needs Docker, Node.js 20+, and a free [ngrok account](https://dashboard.ngrok.com/signup).

```sh
npx @ngrok/n8n
```

On the first run it asks for your ngrok authtoken and saves it, unless you already use the ngrok CLI.
To install the `n8n-ngrok` command instead, run `npm install -g @ngrok/n8n`.

The launcher:

1. Finds your ngrok authtoken (`--authtoken`, `NGROK_AUTHTOKEN`, or the ngrok CLI's config).
2. Starts n8n in Docker, bound to `localhost` only, with its webhook URL set to your ngrok URL.
3. On a brand-new instance, keeps the public URL closed until you create the owner account at
   `http://localhost:5678`. Otherwise whoever reached the URL first could claim your instance.
   It keeps checking while it runs: if n8n is reset and loses its owner, the public URL closes again.
4. Opens the tunnel on your account's permanent dev domain, so the URL stays the same across restarts.

### n8n installed with npm (2.x)?

n8n 3.x is only published as a Docker image, but if you run n8n 2.x from npm, use it directly:

```sh
npx @ngrok/n8n --runtime native
```

It runs `n8n start` from your PATH with your usual `~/.n8n` data, bound to `localhost`, with the public
URL set. Everything else (owner check, banner, crash restart, Ctrl+C) works the same.

### Already running n8n?

Attach a tunnel to it instead:

```sh
npx @ngrok/n8n --tunnel-only            # n8n on localhost:5678
npx @ngrok/n8n --tunnel-only --port 8080 --host 192.168.1.20
```

It prints the lines to add to n8n's environment (`N8N_WEBHOOK_URL`, `WEBHOOK_URL`, `N8N_PROXY_HOPS`).
n8n reads its public URL only at startup, so restart it once. Your ngrok URL is permanent, so it's a
one-time change. If n8n runs in Docker on the same machine, the launcher checks the setting for you.

Every webhook lives under the same URL: `https://<your-domain>/webhook/<path>`. Add integrations as new
workflows; there's no need to run the launcher twice.

### Connecting accounts (Google, Slack, Microsoft, ...)

Many n8n nodes connect to your accounts with a "Sign in with ..." button (OAuth). The provider sends
your browser back to n8n's **public URL**, and n8n only accepts it if you're logged in to n8n there.
So when connecting an account, **open the editor at your public URL**, not `localhost`. From
`localhost`, the sign-in ends with "Error: Unauthorized".

In the provider's developer console, use the **OAuth Redirect URL** that n8n shows on the credential
screen. On ngrok's free plan you'll see ngrok's browser warning page during the sign-in; click through.
Once connected, n8n refreshes the tokens itself, so you only need the public editor while connecting.

For Google Sheets, enable both the **Google Sheets API** and the **Google Drive API** in your Google
Cloud project.

### Choosing your domain

By default you get your ngrok account's free dev domain, which never changes. To use your own:

```sh
npx @ngrok/n8n --domain hooks.example.com
```

Picking a name on ngrok's domain (e.g. `my-n8n.ngrok.app`) or using your own domain (e.g.
`hooks.example.com`, set up under Domains in the ngrok dashboard) needs a paid ngrok plan. The domain is
remembered for next time; you can also set `NGROK_DOMAIN`. To go back to your free dev domain, pass it
with `--domain` (it's under Domains in the [ngrok dashboard](https://dashboard.ngrok.com/domains)). If
your URL ever changes, the launcher warns you, because webhooks registered with the old URL (e.g. on
GitHub or Stripe) need updating by hand.

## Secure your instance

Like the old `--tunnel`, the whole instance is reachable at your URL, behind n8n's login. We strongly
recommend:

1. Turning on two-factor login in n8n.
2. Adding authentication to Webhook and MCP trigger nodes.
3. Attaching a traffic policy, e.g. keep the editor off the internet entirely with the built-in one:
   `npx @ngrok/n8n --traffic-policy webhooks-only`. Connect your accounts first (see above), since
   that needs the public editor. See [policies/](policies/) for what it allows, or pass your own
   file. On ngrok's free plan, traffic policies spend your account credit.
4. Keeping n8n updated. The launcher warns you when your n8n version has known security issues that
   need no login.

## Staying online

- If n8n crashes, the launcher restarts it and keeps the public URL up.
- A watchdog reconnects the tunnel if it dies silently.
- `--keep-awake` (macOS) stops the Mac idle-sleeping while running. Closing the lid still sleeps it.

Webhooks fail while the launcher is stopped. Stripe and Telegram retry for a while; Slack and Twilio
mostly don't. For anything beyond development, use the always-on setup below.

## Always-on with Docker Compose

On a machine that stays on (home server, Raspberry Pi, VPS):

```sh
npx @ngrok/n8n compose --dir ~/n8n
cd ~/n8n
docker compose up -d
docker compose logs -f ngrok    # first run: create your n8n owner at http://localhost:5678
```

`compose` writes a `docker-compose.yml` and a private `.env` (your authtoken and domain). It runs n8n plus
the `ghcr.io/ngrok-samples/n8n-ngrok` container in tunnel-only mode, both with `restart: unless-stopped`, so they come back after
crashes and reboots. To attach the `webhooks-only` traffic policy, uncomment the line in the generated
file. Don't run the plain launcher with the same domain at the same time; they'd compete for it.

**Already have n8n in Compose?** Add the tunnel as a service and point it at your n8n service:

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
    command: ["--tunnel-only", "--host", "n8n", "--wait", "600", "--n8n-configured", "--local-url", "http://localhost:5678"]
```

Put `NGROK_AUTHTOKEN` and `NGROK_DOMAIN` in your `.env`. Your dev domain is under Domains in the
[ngrok dashboard](https://dashboard.ngrok.com/domains). Then `docker compose up -d`.

## Options

Run `npx @ngrok/n8n --help`. Highlights: `--tunnel-only`, `--traffic-policy <file or name>`, `--domain`,
`--env-file <file>` (extra n8n settings such as timezone or database), `--volume`, `--n8n-version`.

## Development

```sh
git clone https://github.com/ngrok-samples/n8n-ngrok && cd n8n-ngrok
npm install && npm run build
node dist/cli.js
```

- `npm run build` compiles `src/` to `dist/`.
- `npm test` runs unit tests. `node test/pack-check.mjs` installs the packed npm package into an empty
  project and runs it.
- `test/compose.sh` runs the Compose setup end to end: crash recovery, a traffic policy, and (in CI)
  a Docker daemon restart. `test/compose-existing.sh` tests the README's existing-Compose snippet.
- `test/native.sh` tests `--runtime native`. Run it in a container with n8n 2.x from npm:
  `docker build -f test/Dockerfile.native -t n8n-ngrok-native-test . && docker run --rm -e NGROK_AUTHTOKEN n8n-ngrok-native-test`
- `test/smoke.sh` (`N8N_VERSION=2.50.8 ./test/smoke.sh`) and `test/tunnel-only.sh` run end-to-end tests
  against real n8n (need Docker and an ngrok authtoken). CI runs them for n8n 1.x, 2.x and 3.x when the
  `NGROK_AUTHTOKEN` repo secret is set.
- `prototype/` holds the research scripts behind the design (traffic policy, owner check, form/chat pages).
- Releases: bump `version` in `package.json`, then push a matching tag (`v0.1.1`). The release workflow
  publishes to npm with trusted publishing and pushes the `ghcr.io/ngrok-samples/n8n-ngrok` image.

## License

MIT
