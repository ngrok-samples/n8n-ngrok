// The built-in "editor stays local" traffic policy (CENG-65 default mode).
export const PUBLIC_PREFIXES = ['/webhook/', '/webhook-waiting/', '/form/', '/form-waiting/'];

// Match on raw_path: the exact path n8n will receive. req.url.path is normalized by ngrok
// (dot segments resolved, %2f decoded), so deciding on it while ngrok forwards the raw path
// lets "/rest/../webhook/x" or "/webhook%2fx" be judged as one path and delivered as another.
const isPublic = [
  ...PUBLIC_PREFIXES.map((p) => `req.url.raw_path.startsWith('${p}')`),
  "req.url.raw_path == '/healthz'",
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
        // Second layer: reject any segment that is exactly "." or ".." in any spelling
        // (literal, %2e, mixed, with / \\ %2f %5c separators). Legit webhook URLs never contain
        // such segments; dots inside names ("my.hook", ".well-known", "file..txt") still pass.
        // Query strings are not part of raw_path, so they are never inspected.
        name: 'reject-dot-segments',
        expressions: ["req.url.raw_path.matches('(?i)(^|/|\\\\\\\\|%2f|%5c)(\\\\.|%2e){1,2}($|/|\\\\\\\\|%2f|%5c)')"],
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
