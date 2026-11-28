// The one command that receives a secret an agent asked for (agent-secrets.mjs). The engine runs it itself, so nothing
// the agent controls ever holds the value: no shell, a clean environment, a time limit, a bounded output, and every
// usual written form of the value hidden before that output goes anywhere.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cleanEnv, killTree, IS_WIN } from '../../platform/proc.mjs';
import { winPlan, resolveWin } from '../../platform/proc-win.mjs';

export const RUN_MINUTES = 5;
export const RUN_MINUTES_MAX = 10;
const MAX_PROGRAM = 1000;
const MAX_ARGS = 100;
const MAX_COMMAND = 16_000; // program and arguments together: what a person can still read on the card
const HEAD = 30_000; // bytes of each stream kept from the start
const TAIL = 10_000; // and from the end
const AFTER_EXIT_MS = 2000; // a process left behind may hold the output open for ever

// Line breaks, terminal controls and the characters that reorder or hide text would make the card show something else
// than what runs.
const UNSHOWABLE_RANGES = [[0x00, 0x1f], [0x7f, 0x9f], [0xad, 0xad], [0x61c, 0x61c], [0x180e, 0x180e], [0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x2069], [0xfeff, 0xfeff]];
const unshowable = (text) => [...text].some((c) => UNSHOWABLE_RANGES.some(([from, to]) => c.codePointAt(0) >= from && c.codePointAt(0) <= to));
// Variables that change which code a program runs: a secret never goes in one.
const STEERING = /^(PATH|PATHEXT|COMSPEC|SYSTEMROOT|WINDIR|SHELL|IFS|ENV|BASH_ENV|NODE_OPTIONS|NODE_PATH|PYTHONPATH|PYTHONSTARTUP|PERL5OPT|RUBYOPT|JAVA_TOOL_OPTIONS|LD_.*|DYLD_.*|GIT_.*COMMAND|GIT_EXEC_PATH|ORB_.*)$/i;

export const steersPrograms = (name) => STEERING.test(String(name));

// → { program, args } or null when it is not a program with a list of plain arguments.
export function checkCommand(program, args = []) {
  if (typeof program !== 'string' || !program.trim() || program.length > MAX_PROGRAM || unshowable(program)) return null;
  if (!Array.isArray(args) || args.length > MAX_ARGS || args.some((a) => typeof a !== 'string' || unshowable(a))) return null;
  if (args.reduce((n, a) => n + a.length, program.length) > MAX_COMMAND) return null;
  return { program, args: [...args] };
}

// The command as one line: what the card shows and what the guard reads. Never run: the program gets the list.
const PLAIN_WORD = /^[A-Za-z0-9_\-.\/\\:=@+,]+$/;
const quoted = (word) => (PLAIN_WORD.test(word) ? word : `"${word.replace(/"/g, '\\"')}"`);
export const commandLine = (program, args) => [program, ...args].map(quoted).join(' ');

// The real folder of `cwd` when it is `root` or inside it (links and junctions followed), else null.
export function folderInside(root, cwd) {
  try {
    const base = fs.realpathSync.native(path.resolve(root));
    const real = fs.realpathSync.native(path.resolve(base, cwd ?? '.'));
    const rel = path.relative(base, real);
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
    return fs.statSync(real).isDirectory() ? real : null;
  } catch { return null; }
}

// The file a program name stands for: an absolute path, or a name found in the PATH. Never something in the working
// folder (the agent's project) picked up by its bare name.
export function findProgram(program, env = cleanEnv()) {
  if (IS_WIN) return resolveWin(program, env);
  const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } };
  if (path.isAbsolute(program)) return isFile(program) ? program : null;
  if (program.includes('/')) return null;
  return String(env.PATH ?? '').split(':').filter((d) => path.isAbsolute(d)).map((d) => path.join(d, program)).find(isFile) ?? null;
}

// ---- hiding the value
const MASK = Buffer.from('[secreto]');
const SHORTEST_FORM = 4; // an encoded form shorter than this would hide ordinary text

// Every way the value is usually written: as it is (UTF-8 and UTF-16LE), base64 and base64url at the three positions it
// can start at inside longer data, hex, URL-encoded and as a JSON string.
export function secretForms(secret) {
  const forms = new Map();
  const add = (bytes, min = SHORTEST_FORM) => { if (bytes.length >= min) forms.set(bytes.toString('latin1'), bytes); };
  const text = (s) => add(Buffer.from(s, 'utf8'));
  for (const value of new Set([secret, secret.trim()])) {
    if (!value) continue;
    for (const bytes of [Buffer.from(value, 'utf8'), Buffer.from(value, 'utf16le')]) {
      add(bytes, 1);
      const hex = bytes.toString('hex');
      text(hex); text(hex.toUpperCase());
      for (let skip = 0; skip < 3; skip++) {
        const padded = Buffer.concat([Buffer.alloc(skip), bytes]).toString('base64');
        const bare = padded.replace(/=+$/, '');
        // the characters made of the value's bits only start here and end there; the longer ones are for data that
        // ends with the value
        const from = Math.ceil((8 * skip) / 6); const to = Math.floor((8 * (skip + bytes.length)) / 6);
        for (const form of [padded.slice(from), bare.slice(from), bare.slice(from, to)]) { text(form); text(form.replace(/\+/g, '-').replace(/\//g, '_')); }
      }
    }
    const every = Buffer.from(value, 'utf8').toString('hex').replace(/../g, '%$&');
    text(every); text(every.toUpperCase());
    for (const encode of [encodeURIComponent, encodeURI]) {
      let url; try { url = encode(value); } catch { continue; }
      for (const form of [url, url.replace(/%20/g, '+'), url.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase())]) text(form);
    }
    text(new URLSearchParams([['', value]]).toString().slice(1));
    text(JSON.stringify(value).slice(1, -1));
  }
  return [...forms.values()];
}

// A byte stream with every form of the value replaced, also one split between chunks: the last bytes wait for the next
// chunk, and overlapping finds are hidden as one.
export function createMasker(secret, write) {
  const forms = secretForms(secret);
  const hold = Math.max(0, ...forms.map((f) => f.length - 1));
  let tail = Buffer.alloc(0);
  let covered = 0; // bytes at the start of `tail` already behind a mask
  const run = (chunk, last) => {
    const buf = Buffer.concat([tail, chunk]);
    const cut = last ? buf.length : Math.max(0, buf.length - hold);
    if (!cut) { tail = buf; return; }
    const found = covered ? [[0, covered]] : [];
    for (const form of forms) for (let at = buf.indexOf(form); at >= 0 && at < cut; at = buf.indexOf(form, at + 1)) found.push([at, at + form.length]);
    found.sort((a, b) => a[0] - b[0]);
    const spans = [];
    for (const [a, b] of found) { const prev = spans.at(-1); if (prev && a <= prev[1]) prev[1] = Math.max(prev[1], b); else spans.push([a, b]); }
    let pos = 0;
    for (const [a, b] of spans) {
      if (a >= cut) break;
      if (a > pos) write(buf.subarray(pos, a));
      if (!(a === 0 && covered)) write(MASK);
      pos = b;
    }
    if (pos < cut) write(buf.subarray(pos, cut));
    covered = Math.max(0, pos - cut);
    tail = Buffer.from(buf.subarray(cut));
  };
  return {
    push: (chunk) => run(Buffer.from(chunk), false),
    end: () => { run(Buffer.alloc(0), true); tail = Buffer.alloc(0); covered = 0; }
  };
}

// The start and the end of a stream.
function bounded() {
  const head = []; let headSize = 0; let tail = Buffer.alloc(0); let dropped = 0;
  return {
    write(bytes) {
      const room = HEAD - headSize;
      if (room > 0) { const part = Buffer.from(bytes.subarray(0, room)); head.push(part); headSize += part.length; }
      const rest = bytes.subarray(Math.max(0, room));
      if (!rest.length) return;
      const all = Buffer.concat([tail, rest]);
      dropped += Math.max(0, all.length - TAIL);
      tail = Buffer.from(all.subarray(Math.max(0, all.length - TAIL)));
    },
    text: () => Buffer.concat([...head, ...(dropped ? [Buffer.from(`\n[… ${dropped} bytes …]\n`)] : []), tail]).toString('utf8')
  };
}

// Runs the command with the value in the variable `envName` of that process, or on its standard input.
// → { done: Promise<{ code, stdout, stderr, stopped, error }>, stop(why) }. stopped: 'timeout' or what stop() was given.
export function runWithSecret({ program, args, cwd, envName = null, secret, timeoutMs }) {
  const out = bounded(); const err = bounded();
  const masks = { out: createMasker(secret, out.write), err: createMasker(secret, err.write) };
  let child = null; let stopped = null; let timer = null;
  const stop = (why) => { if (!child || stopped) return; stopped = why; killTree(child); };
  const done = new Promise((resolve) => {
    let over = false; let code = null; let failure = null;
    const finish = () => {
      if (over) return;
      over = true; clearTimeout(timer);
      try { child?.stdout.destroy(); child?.stderr.destroy(); } catch { /* closed */ }
      masks.out.end(); masks.err.end();
      // an error of the system may quote what it was given
      let error = null; if (failure) { const text = bounded(); const m = createMasker(secret, text.write); m.push(Buffer.from(String(failure.message ?? failure))); m.end(); error = text.text(); }
      resolve({ code, stdout: out.text(), stderr: err.text(), stopped, error });
    };
    try {
      const env = cleanEnv();
      // planned before the value is in the environment: finding the program may start another one
      let plan = { command: program, args, verbatim: false };
      if (IS_WIN) plan = winPlan(program, args, env);
      else { const file = findProgram(program, env); if (!file) throw new Error(`ENOENT ${program}`); plan.command = file; }
      if (envName) env[envName] = secret;
      child = spawn(plan.command, plan.args, { cwd, env, shell: false, windowsHide: true, windowsVerbatimArguments: plan.verbatim, detached: !IS_WIN, stdio: [envName ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
      if (envName) delete env[envName];
    } catch (error) { failure = error; finish(); return; }
    child.stdout.on('data', (d) => { if (!over) masks.out.push(d); });
    child.stderr.on('data', (d) => { if (!over) masks.err.push(d); });
    if (!envName) { child.stdin.on('error', () => {}); child.stdin.end(`${secret}\n`); }
    child.on('error', (error) => { failure = error; finish(); });
    child.on('exit', (status) => { code = status; setTimeout(finish, AFTER_EXIT_MS).unref?.(); });
    child.on('close', (status) => { code = status; finish(); });
    timer = setTimeout(() => stop('timeout'), timeoutMs); timer.unref?.();
  });
  return { done, stop };
}
