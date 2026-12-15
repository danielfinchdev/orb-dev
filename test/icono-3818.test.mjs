import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const file = (p) => new URL(`../${p}`, import.meta.url);
const read = (p) => fs.readFileSync(file(p), 'utf8');
// the frames of an .ico: its size and the PNG it holds
const frames = (p) => {
  const b = fs.readFileSync(file(p));
  return Array.from({ length: b.readUInt16LE(4) }, (_, i) => { const e = 6 + 16 * i; return { size: b.readUInt8(e) || 256, png: b.subarray(b.readUInt32LE(e + 12), b.readUInt32LE(e + 12) + b.readUInt32LE(e + 8)) }; });
};

test('icon: the taskbar sizes of a scaled screen use the short mark, as the small ones do', () => {
  assert.match(read('scripts/icono.mjs'), /const SMALL_MAX = 64;/);
  const ico = frames('build/icon.ico');
  assert.deepEqual(ico.map((f) => f.size), [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]);
  for (const f of ico) assert.ok(f.png.equals(fs.readFileSync(file(`build/icons/${f.size}x${f.size}.png`))), `${f.size} px`);
});

test('icon: the test build has its own icon, the same sizes with the «beta» tag, and only that build uses it', () => {
  const ico = frames('build/icon.ico'), beta = frames('build/icon-beta.ico');
  assert.deepEqual(beta.map((f) => f.size), ico.map((f) => f.size));
  beta.forEach((f, i) => assert.ok(!f.png.equals(ico[i].png), `${f.size} px carries the tag`));
  const build = read('scripts/tauri-check-release.mjs');
  assert.match(build, /'\.\.\/build\/icon-beta\.ico'\];/);
  assert.match(build, /JSON\.stringify\(\{ bundle: \{ icon \}, plugins:/);
  assert.doesNotMatch(read('src-tauri/tauri.conf.json'), /icon-beta/);
});
