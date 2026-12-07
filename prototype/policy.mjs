// The built-in "editor stays local" traffic policy (CENG-65 default mode).
// One rule: anything that isn't a webhook, form or health path gets a page pointing to the local editor.
export const PUBLIC_PREFIXES = ['/webhook/', '/webhook-waiting/', '/form/', '/form-waiting/'];

// Match on raw_path, the exact path n8n receives. req.url.path is normalized by ngrok
// (dot segments resolved, %2f decoded) while the raw path is what gets forwarded, so
// deciding on req.url.path lets "/rest/../webhook/x" pass as a webhook and reach n8n as /rest/...
// Dot segments that do start with a public prefix ("/webhook/../rest") are rejected by n8n itself (400).
const isPublic = [
  ...PUBLIC_PREFIXES.map((p) => `req.url.raw_path.startsWith('${p}')`),
  "req.url.raw_path == '/healthz'",
].join(' || ');

export function builtInPolicy({ editorUrl = 'http://localhost:5678' } = {}) {
  const page = `<!doctype html><title>n8n editor is not public</title>
<body style="font-family:system-ui;max-width:40rem;margin:4rem auto;line-height:1.5">
<h1>The n8n editor isn't public</h1>
<p>This address only receives webhooks and forms. Open the editor at
<a href="${editorUrl}">${editorUrl}</a>, or restart with <code>n8n-ngrok --public-editor</code>.</p>
</body>`;
  return {
    on_http_request: [
      {
        name: 'editor-is-local',
        expressions: [`!(${isPublic})`],
        actions: [{ type: 'custom-response', config: { status_code: 403, headers: { 'content-type': 'text/html' }, body: page } }],
      },
    ],
  };
}
