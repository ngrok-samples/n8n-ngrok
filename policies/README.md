# Example traffic policies

`n8n-ngrok` applies no traffic policy by default: like n8n's old `--tunnel` flag, the whole instance is
reachable at your URL, protected by n8n's own login. We strongly recommend attaching one of these:

```sh
n8n-ngrok --traffic-policy policies/webhooks-only.yml
```

| File | What it does |
|---|---|
| `webhooks-only.yml` | Webhooks, forms, MCP and agent paths are public. The editor and API show a page explaining they're blocked. |

When writing your own path rules, match on `req.url.raw_path`, not `req.url.path`. See the comment in
`webhooks-only.yml` for why.
