// Loads the example policies the prototype tests against. The launcher itself applies no policy
// by default; users attach one with --traffic-policy (CENG-65).
import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';

// YAML or JSON file -> JSON string, the form the SDK's traffic_policy option takes.
export function loadPolicy(file) {
  return JSON.stringify(parseYaml(readFileSync(file, 'utf8')));
}

export const WEBHOOKS_ONLY = new URL('../policies/webhooks-only.yml', import.meta.url).pathname;
