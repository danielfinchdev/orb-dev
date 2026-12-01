// Only a PNG this engine just made in core (images.mark, a captured window) can be attached; nothing else of core.
import { tempHome } from './helpers.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ctx } from '../src/platform/context.mjs';
import { placeAttachments, registerOwnImage } from '../src/engine/host/attachments.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const setup = (t) => {
  const { home, base, cleanup } = tempHome(); t.after(cleanup);
  const dir = path.join(ctx.paths.internal, 'imagenes'); fs.mkdirSync(dir, { recursive: true });
  const cwd = path.join(home, 'web', 'p'); fs.mkdirSync(cwd, { recursive: true });
  return { base, dir, cwd };
};
const made = (dir, name = 'zona-1.png') => { const f = path.join(dir, name); fs.writeFileSync(f, PNG); registerOwnImage(f); return f; };

test('a PNG made through the engine attaches, a registered one only a few times', (t) => {
  const { dir, cwd } = setup(t);
  const f = made(dir);
  const [a] = placeAttachments([f], cwd, { now: 1 });
  assert.deepEqual(fs.readFileSync(a.path), PNG);
  for (let i = 2; i <= 5; i++) placeAttachments([f], cwd, { now: i });
  assert.throws(() => placeAttachments([f], cwd, { now: 9 }), /Orb/i, 'used up');
});

test('an entry lapses after a day', (t) => {
  const { dir, cwd } = setup(t);
  const f = path.join(dir, 'zona-2.png'); fs.writeFileSync(f, PNG); registerOwnImage(f, Date.now() - 25 * 3600 * 1000);
  assert.throws(() => placeAttachments([f], cwd));
});

test('anything else in core stays refused', (t) => {
  const { dir, cwd } = setup(t);
  const other = path.join(dir, 'foto.png'); fs.writeFileSync(other, PNG);
  assert.throws(() => placeAttachments([other], cwd), 'another file of the folder');
  const hand = path.join(dir, 'zona-77.png'); fs.writeFileSync(hand, PNG);
  assert.throws(() => placeAttachments([hand], cwd), 'a hand-made zona-*.png');
  const own = made(dir, 'zona-3.png');
  assert.throws(() => placeAttachments([path.join(dir, '..', 'imagenes', 'foto.png')], cwd), 'path with ..');
  assert.throws(() => placeAttachments([path.join(ctx.paths.data, 'orb.db')], cwd), 'core\datos');
  assert.equal(placeAttachments([own], cwd).length, 1);
});

test('a registered file replaced by a link, or swapped, is refused', (t) => {
  const { dir, cwd } = setup(t);
  const secret = path.join(ctx.paths.internal, 'secreto.png'); fs.writeFileSync(secret, PNG);
  const f = made(dir, 'zona-4.png');
  fs.rmSync(f);
  try { fs.symlinkSync(secret, f, 'file'); } catch { fs.writeFileSync(f, 'x'); }
  assert.throws(() => placeAttachments([f], cwd), 'a link in its place');
  const g = made(dir, 'zona-5.png'); fs.rmSync(g); fs.writeFileSync(g, PNG);
  assert.throws(() => placeAttachments([g], cwd), 'a new file with the same name is not the one made');
});

test('a junction in place of the folder is refused', (t) => {
  const { base, dir, cwd } = setup(t);
  const f = made(dir, 'zona-6.png');
  const elsewhere = path.join(ctx.paths.internal, 'otra'); fs.mkdirSync(elsewhere);
  fs.copyFileSync(f, path.join(elsewhere, 'zona-6.png'));
  fs.rmSync(dir, { recursive: true });
  try { fs.symlinkSync(elsewhere, dir, 'junction'); } catch { return; }
  assert.throws(() => placeAttachments([f], cwd));
});
