// Launcher output is prefixed so it stands apart from n8n's own logs.
const PREFIX = '\x1b[36m[n8n-ngrok]\x1b[0m';
const N8N_PREFIX = '\x1b[90m[n8n]\x1b[0m';

export const log = (msg: string) => console.error(`${PREFIX} ${msg}`);
export const warn = (msg: string) => console.error(`${PREFIX} \x1b[33m${msg}\x1b[0m`);
export const fail = (msg: string) => console.error(`${PREFIX} \x1b[31m${msg}\x1b[0m`);

/** Prefix each line of a child process stream. */
export function pipeWithPrefix(stream: NodeJS.ReadableStream, out: NodeJS.WriteStream = process.stderr) {
  let partial = '';
  stream.setEncoding?.('utf8');
  stream.on('data', (chunk: string) => {
    const lines = (partial + chunk).split('\n');
    partial = lines.pop() ?? '';
    for (const line of lines) out.write(`${N8N_PREFIX} ${line}\n`);
  });
  stream.on('end', () => { if (partial) out.write(`${N8N_PREFIX} ${partial}\n`); });
}
