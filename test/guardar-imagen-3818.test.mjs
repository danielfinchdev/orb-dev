// «Guardar en el PC» (images.export) and a marked zone that can be sent (images.mark → sessions.send), through the engine.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempHome, until, startEngine } from './helpers.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { chatMethods } from '../src/engine/api/chat.mjs';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
let t; let engine; let call; let out;

before(async () => {
  t = tempHome();
  engine = await startEngine(t.home);
  ({ call } = engine);
  await call('projects.create', { name: 'web' });
  await call('projects.setActive', { name: 'web' });
  out = path.join(path.dirname(t.home), `guardar-${Date.now()}`); fs.mkdirSync(out);
});
after(async () => { await engine?.stop(); t.cleanup(); fs.rmSync(out, { recursive: true, force: true }); });

test('a marked zone can be attached to a message; another file of core cannot', async () => {
  const s = await call('sessions.create', { agent: 'codex', project: 'web', title: 'Marca' });
  const mark = await call('images.mark', { dataUrl: PNG });
  await call('sessions.send', { id: s.id, text: 'mira', images: [mark.path] });
  const item = await until(async () => (await call('sessions.items', { id: s.id })).find((i) => i.kind === 'text' && i.role === 'user' && i.body?.images), 'mensaje con imagen', 10000);
  assert.equal(item.body.images.length, 1);
  const hand = path.join(path.dirname(mark.path), 'zona-1.png'); fs.writeFileSync(hand, Buffer.from(PNG.split(',')[1], 'base64'));
  for (const bad of [hand, path.join(t.home, 'core', 'datos', 'orb.db')]) {
    const r = await call('sessions.create', { agent: 'codex', project: 'web', title: 'Mala' });
    await assert.rejects(call('sessions.send', { id: r.id, text: 'otra', images: [bad] }), /Orb/);
  }
});

// The method is run directly: the engine only serves it once permissions.mjs lists it as a PC-only method.
const exporter = (home) => chatMethods({ allowedImage: (f) => {
  const real = (() => { try { return fs.realpathSync(f); } catch { throw new Error('no se puede abrir'); } })();
  if (!/\.png$/i.test(real) || !real.startsWith(home)) throw new Error('no se puede abrir');
  return real;
} })['images.export'];

test('images.export copies into the chosen folder with a readable name and never overwrites', async () => {
  const mark = await call('images.mark', { dataUrl: PNG });
  const exp = exporter(t.home);
  const a = exp({ path: mark.path, folder: out, title: 'Un gato naranja' });
  const b = exp({ path: mark.path, folder: out, title: 'Un gato naranja' });
  assert.equal(a.name, 'un-gato-naranja.png'); assert.equal(b.name, 'un-gato-naranja-2.png');
  assert.ok(fs.existsSync(a.path) && fs.existsSync(b.path));
  fs.writeFileSync(path.join(out, 'imagen.png'), 'mio');
  const c = exp({ path: mark.path, folder: out });
  assert.notEqual(c.name, 'imagen.png');
  assert.equal(fs.readFileSync(path.join(out, 'imagen.png'), 'utf8'), 'mio', 'a file of the user is never overwritten');
});

test('images.export refuses core, a missing folder and a picture that is not allowed', async () => {
  const mark = await call('images.mark', { dataUrl: PNG });
  const exp = exporter(t.home);
  for (const folder of [path.join(t.home, 'core', 'datos'), path.join(t.home, 'core'), path.join(out, 'no-existe')]) assert.throws(() => exp({ path: mark.path, folder }), /carpeta|folder/);
  const outside = path.join(out, 'fuera.png'); fs.copyFileSync(mark.path, outside);
  assert.throws(() => exp({ path: outside, folder: out }), /no se puede abrir/);
  assert.throws(() => exp({ path: path.join(t.home, 'core', 'orb.json'), folder: out }), /no se puede abrir/);
});
