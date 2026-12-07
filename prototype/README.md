# CENG-71 prototype

Throwaway scripts that check how n8n behaves behind an ngrok tunnel before the real launcher is built.
They need Docker running and an ngrok authtoken (`NGROK_AUTHTOKEN` or the ngrok CLI's `ngrok.yml`).

| Script | Checks |
|---|---|
| `owner-check.mjs [image]` | How a fresh n8n reports "no owner yet", and that the flag flips after setup |
| `policy-check.mjs [policy]` | A traffic policy (default `policies/webhooks-only.yml`) against a live tunnel, SDK start time, dev domain, offline status |
| `pages-check.mjs` | Real Form Trigger and hosted Chat Trigger pages through the tunnel |
| `policy.mjs` | Loads a YAML/JSON policy file into the JSON string the SDK takes |

```sh
npm install
node prototype/owner-check.mjs docker.n8n.io/n8nio/n8n:2.50.8
node prototype/policy-check.mjs
```
