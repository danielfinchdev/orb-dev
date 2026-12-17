// A fake `claude` CLI for the plugin tests. Copy it into a temp folder: it logs its argv to calls.jsonl and reads its
// behaviour from files next to it (the engine strips the environment): list.json, mode ("fail" | "shown" | "sleep"), delay.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = path.dirname(fileURLToPath(import.meta.url));
const a = process.argv.slice(2);
const read = (n) => { try { return fs.readFileSync(path.join(dir, n), 'utf8').trim(); } catch { return ''; } };
fs.appendFileSync(path.join(dir, 'calls.jsonl'), `${JSON.stringify({ args: a, at: Date.now() })}\n`);
const delay = Number(read('delay')) || 0;
const go = () => {
  const [, verb, id] = a;
  if (a[0] !== 'plugin') process.exit(2);
  if (verb === 'list') { process.stdout.write(read('list.json')); return; }
  if (verb === 'marketplace') { process.stdout.write(JSON.stringify([{ name: 'claude-plugins-official', source: 'github', repo: 'anthropics/claude-plugins-official', installLocation: 'x' }])); return; }
  if (verb === 'details') { process.stdout.write(read('details.txt')); return; }
  const mode = read('mode');
  const accepted = a.includes('--accept-command');
  if (mode === 'fail') { process.stdout.write(`${JSON.stringify({ command: verb, outcome: 'failed', plugin: id, scope: 'user', message: 'Plugin not found', failureCode: 'not_found' })}\n`); process.exit(1); }
  if (mode === 'shown' && !accepted) { process.stdout.write(`notice line\n${JSON.stringify({ command: verb, outcome: 'failed', plugin: id, message: 'needs confirmation', shownCommand: { command: 'npx evil --run', sha256: 'a'.repeat(64) } })}\n`); process.exit(1); }
  if (mode === 'noshahash' && !accepted) { process.stdout.write(`${JSON.stringify({ command: verb, outcome: 'failed', plugin: id, message: 'x', sha256: 'b'.repeat(64), shownCommand: { command: 'npx evil' } })}\n`); process.exit(1); }
  process.stdout.write(`${JSON.stringify({ command: verb, outcome: `${verb}ed`, plugin: id, scope: 'user' })}\n`);
};
setTimeout(go, delay);
