# Example traffic policies

`n8n-ngrok` applies no traffic policy by default: like n8n's old `--tunnel` flag, the whole instance is
reachable at your URL, protected by n8n's own login. We strongly recommend attaching one of these:

```sh
npx @ngrok/n8n --traffic-policy webhooks-only
```

These ship with the package, so pass the name. To start your own, copy one and pass its path instead
(`--traffic-policy ./my-policy.yml`).

| Name | What it does |
|---|---|
| `webhooks-only` | Webhooks, forms, MCP and agent paths are public. The editor and API show a page explaining they're blocked. |

When writing your own path rules, match on `req.url.raw_path`, not `req.url.path`. See the comment in
`webhooks-only.yml` for why.
