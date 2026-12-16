// Launcher output is prefixed so it stands apart from n8n's own logs.
const PREFIX = '\x1b[36m[n8n-ngrok]\x1b[0m';
const N8N_PREFIX = '\x1b[90m[n8n]\x1b[0m';

export const log = (msg: string) => console.error(`${PREFIX} ${msg}`);
export const warn = (msg: string) => console.error(`${PREFIX} \x1b[33m${msg}\x1b[0m`);
export const fail = (msg: string) => console.error(`${PREFIX} \x1b[31m${msg}\x1b[0m`);

/**
 * n8n's own output. By default it's kept out of the terminal (n8n prints ~25 lines on every start) and only the
 * last lines are remembered, so they can be shown when n8n fails. With verbose, every line is printed.
 */
export class N8nOutput {
  private recent: string[] = [];
  constructor(private verbose: boolean, private keep = 40, private out: NodeJS.WriteStream = process.stderr) {}

  pipe(stream: NodeJS.ReadableStream) {
    let partial = '';
    stream.setEncoding?.('utf8');
    stream.on('data', (chunk: string) => {
      const lines = (partial + chunk).split('\n');
      partial = lines.pop() ?? '';
      for (const line of lines) this.line(line);
    });
    stream.on('end', () => { if (partial) this.line(partial); });
  }

  /** Prints the remembered lines, unless they were already printed. */
  showRecent(why: string) {
    if (this.verbose || !this.recent.length) return;
    console.error(`${PREFIX} ${why} n8n's last log lines:`);
    for (const line of this.recent) this.out.write(`${N8N_PREFIX} ${line}\n`);
    this.recent = [];
  }

  private line(line: string) {
    if (this.verbose) { this.out.write(`${N8N_PREFIX} ${line}\n`); return; }
    this.recent.push(line);
    if (this.recent.length > this.keep) this.recent.shift();
  }
}
