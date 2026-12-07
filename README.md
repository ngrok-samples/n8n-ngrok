# n8n-ngrok

> Work in progress. Not yet published to npm.

One command to run [n8n](https://n8n.io) with a public [ngrok](https://ngrok.com) URL, so webhooks from
Telegram, Stripe, Slack, GitHub and others reach your self-hosted n8n. It replaces n8n's discontinued
`n8n start --tunnel`.

Not an official n8n project.

## Quick start

Needs Docker, Node.js 20+, and a free [ngrok account](https://dashboard.ngrok.com/signup).

```sh
git clone https://github.com/ngrok-samples/n8n-ngrok && cd n8n-ngrok
npm install && npm run build
node dist/cli.js
```

The launcher:

1. Finds your ngrok authtoken (`--authtoken`, `NGROK_AUTHTOKEN`, or the ngrok CLI's config).
2. Starts n8n in Docker, bound to `localhost` only, with its webhook URL set to your ngrok URL.
3. On a brand-new instance, keeps the public URL closed until you create the owner account at
   `http://localhost:5678`. Otherwise whoever reached the URL first could claim your instance.
4. Opens the tunnel on your account's permanent dev domain, so the URL stays the same across restarts.

Every webhook lives under the same URL: `https://<your-domain>/webhook/<path>`. Add integrations as new
workflows; there's no need to run the launcher twice.

## Secure your instance

Like the old `--tunnel`, the whole instance is reachable at your URL, behind n8n's login. We strongly
recommend:

1. Turning on two-factor login in n8n.
2. Adding authentication to Webhook and MCP trigger nodes.
3. Attaching a traffic policy, e.g. keep the editor off the internet entirely:
   `node dist/cli.js --traffic-policy policies/webhooks-only.yml`. See [policies/](policies/).
   On ngrok's free plan, traffic policies spend your account credit.
4. Keeping n8n updated.

## Options

Run `node dist/cli.js --help`.

## Development

- `npm run build` compiles `src/` to `dist/`.
- `test/smoke.sh` runs an end-to-end test against a fresh n8n (needs Docker and an ngrok authtoken).
- `prototype/` holds the research scripts behind the design (traffic policy, owner check, form/chat pages).

## License

MIT
