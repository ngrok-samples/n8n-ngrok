// The built-in "editor stays local" traffic policy (CENG-65 default mode).
export const PUBLIC_PREFIXES = ['/webhook/', '/webhook-waiting/', '/form/', '/form-waiting/'];

const isPublic = [
  ...PUBLIC_PREFIXES.map((p) => `req.url.path.startsWith('${p}')`),
  "req.url.path == '/healthz'",
].join(' || ');

export function builtInPolicy({ editorUrl = 'http://localhost:5678' } = {}) {
  const page = `<!doctype html><title>n8n editor is not public</title>
<body style="font-family:system-ui;max-width:40rem;margin:4rem auto;line-height:1.5">
<h1>The n8n editor isn't public</h1>
<p>This address only receives webhooks and forms. Open the editor at
<a href="${editorUrl}">${editorUrl}</a>, or restart with <code>n8n-ngrok --public-editor --traffic-policy ./policy.yml</code>.</p>
</body>`;
  return {
    on_http_request: [
      {
        // ngrok evaluates req.url.path after normalizing it, but forwards the raw path.
        // "/rest/../webhook/x" would pass as /webhook/x and reach n8n as /rest/../webhook/x.
        // Reject dot segments, encoded dots/slashes and backslashes outright.
        name: 'reject-ambiguous-paths',
        expressions: ["req.url.raw_path.matches('(?i)(/\\\\.|%2e|%2f|%5c|\\\\\\\\)')"],
        actions: [{ type: 'custom-response', config: { status_code: 400, body: 'bad path' } }],
      },
      {
        name: 'no-websocket-upgrades-on-public-paths',
        expressions: [`(${isPublic}) && 'upgrade' in req.headers`],
        actions: [{ type: 'custom-response', config: { status_code: 400, body: 'websocket upgrades are not allowed here' } }],
      },
      {
        name: 'editor-is-local',
        expressions: [`!(${isPublic})`],
        actions: [{ type: 'custom-response', config: { status_code: 403, headers: { 'content-type': 'text/html' }, body: page } }],
      },
    ],
  };
}
