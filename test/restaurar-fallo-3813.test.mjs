// 3.8.13: a restore that fails midway puts everything back (the database with its journal, half handled folders), and
// when something truly cannot go back, says what and where it is.
import { tempHome } from './helpers.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { applyPendingRestore, pendingDir } from '../src/domain/data/backup.mjs';
import { paths } from '../src/platform/paths.mjs';

let t;
before(() => { t = tempHome(); });
after(() => t.cleanup());

const put = (root, files) => { for (const [name, text] of Object.entries(files)) { const f = path.join(root, ...name.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); } };
// Every file under a folder, with its text.
const tree = (root, rel = '') => (fs.existsSync(path.join(root, rel)) ? fs.readdirSync(path.join(root, rel), { withFileTypes: true }) : [])
  .reduce((all, e) => Object.assign(all, e.isDirectory() ? tree(root, `${rel}${e.name}/`) : { [`${rel}${e.name}`]: fs.readFileSync(path.join(root, rel, e.name), 'utf8') }), {});

const OLD = { 'core/datos/orb.db': 'old db', 'core/datos/orb.db-wal': 'latest changes', 'core/datos/orb.db-shm': 'index', 'core/bitacora/a.md': 'old a', 'core/bitacora/b.md': 'old b', 'web/pizarra/p.excalidraw': 'old board' };
const NEW = { 'core/datos/orb.db': 'new db', 'core/bitacora/a.md': 'new a', 'core/bitacora/b.md': 'new b', 'web/pizarra/p.excalidraw': 'new board' };
let n = 0;
function setup() {
  const home = path.join(t.base, `casa${n += 1}`); const ready = pendingDir(home);
  put(home, OLD); put(ready, NEW);
  fs.writeFileSync(path.join(ready, 'listo.json'), JSON.stringify({ from: 'copia.orbbak', header: {} }));
  const aside = () => { const d = fs.readdirSync(paths(home).internal).find((x) => x.startsWith('antes-de-restaurar')); return d ? path.join(paths(home).internal, d) : null; };
  const now = () => Object.fromEntries(Object.keys(OLD).map((k) => { const f = path.join(home, ...k.split('/')); return [k, fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null]; }));
  const leftAside = () => (aside() ? tree(aside()) : {});
  const kept = () => { const all = tree(ready); delete all['listo.fallido.json']; return all; };
  return { home, ready, aside, now, leftAside, kept };
}
const slash = (p) => String(p).split(path.sep).join('/');
const refuse = () => { throw Object.assign(new Error('EBUSY: locked'), { code: 'EBUSY' }); };
// A file system where chosen renames, copies or deletes fail, as with a locked file.
const io = ({ rename = () => false, cp = () => false, rm = () => false } = {}) => ({
  ...fs,
  renameSync: (from, to) => { if (rename(slash(from))) refuse(); fs.renameSync(from, to); },
  cpSync: (from, to, o) => { if (cp(slash(from))) refuse(); fs.cpSync(from, to, o); },
  rmSync: (p, o) => { if (rm(slash(p))) refuse(); fs.rmSync(p, o); },
});
const inHome = (from, end) => from.endsWith(end) && !from.includes('restaurar');

test('a failure midway brings the database back with its journal files', () => {
  const s = setup();
  // the last unit (the project's whiteboard) is locked: it can be neither renamed nor copied
  const stuck = (from) => inHome(from, '/web/pizarra');
  assert.throws(() => applyPendingRestore(s.home, { io: io({ rename: stuck, cp: stuck }) }), /restaurar:.*como estaban/);
  assert.deepEqual(s.now(), OLD);
  assert.deepEqual(s.kept(), NEW);
  assert.equal(s.kept()['core/datos/orb.db'], 'new db', 'the copy is kept');
  assert.deepEqual(s.leftAside(), {});
});

test('a locked journal changes nothing', () => {
  const s = setup();
  const shm = (from) => inHome(from, '/core/datos/orb.db-shm');
  assert.throws(() => applyPendingRestore(s.home, { io: io({ rename: shm, cp: shm }) }), /como estaban/);
  assert.deepEqual(s.now(), OLD);
  assert.deepEqual(s.leftAside(), {});
});

test('a folder copied but only partly deleted is made whole again', () => {
  const s = setup();
  const folder = `${slash(s.home)}/core/bitacora`;
  const rm = (p) => { if (p !== folder) return false; fs.rmSync(path.join(s.home, 'core', 'bitacora', 'a.md')); return true; };
  assert.throws(() => applyPendingRestore(s.home, { io: io({ rename: (from) => from === folder, rm }) }), /como estaban/);
  assert.deepEqual(s.now(), OLD);
  assert.deepEqual(s.leftAside(), {});
});

test('an incoming unit whose only complete copy ended at its place is kept there and named', () => {
  const s = setup();
  const source = slash(path.join(s.ready, 'web', 'pizarra'));
  const target = `${slash(s.home)}/web/pizarra`;
  // the move falls back to copying, the source is only partly deleted and nothing can be copied back to it
  const rm = (p) => { if (p !== source) return false; fs.rmSync(path.join(s.ready, 'web', 'pizarra', 'p.excalidraw')); return true; };
  let said = '';
  assert.throws(() => applyPendingRestore(s.home, { io: io({ rename: (from) => from === source, cp: (from) => from === target, rm }) }), (e) => { said = e.message; return true; });
  assert.equal(s.now()['web/pizarra/p.excalidraw'], 'new board');
  assert.equal(s.leftAside()['web/pizarra/p.excalidraw'], 'old board');
  assert.ok(said.includes(s.aside()) && /En web\/pizarra pueden haber quedado/.test(said), said);
  assert.doesNotMatch(said, /siguen como estaban/);
});

test('what cannot be put back is named with the folder that holds it, and the old journal never meets another database', () => {
  const s = setup();
  // the whiteboard stops the restore, and the old database cannot come back from where it was set aside
  const stuck = (from) => inHome(from, '/web/pizarra') || (from.includes('antes-de-restaurar') && from.endsWith('/core/datos/orb.db'));
  let said = '';
  assert.throws(() => applyPendingRestore(s.home, { io: io({ rename: stuck, cp: stuck }) }), (e) => { said = e.message; return true; });
  const aside = s.aside();
  assert.ok(said.includes(aside) && said.includes('core/datos/orb.db'), said);
  assert.doesNotMatch(said, /siguen como estaban/);
  assert.equal(s.leftAside()['core/datos/orb.db'], 'old db');
  assert.equal(s.leftAside()['core/datos/orb.db-wal'], 'latest changes');
  assert.equal(s.now()['core/datos/orb.db-wal'], null);
  assert.equal(s.now()['core/bitacora/a.md'], 'old a');
});

test('a restore that works takes the old journal away and leaves no note of its own', () => {
  const s = setup();
  const r = applyPendingRestore(s.home);
  assert.deepEqual(s.now(), { ...NEW, 'core/datos/orb.db-wal': null, 'core/datos/orb.db-shm': null });
  assert.ok(!fs.existsSync(path.join(s.home, 'listo.json')) && !fs.existsSync(s.ready));
  assert.equal(tree(r.aside)['core/datos/orb.db-wal'], 'latest changes');
});
