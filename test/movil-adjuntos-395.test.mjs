// A picture a phone uploaded lives in core\adjuntos-movil, which is Orb's own data: a message may attach it only once
// the PC has checked it is one of its uploads (remote.mjs registers it right after guardCall).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { placeAttachments, registerOwnImage } from '../src/engine/host/attachments.mjs';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1]);
const GIF = Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'latin1');

function place() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-adj-'));
  const core = path.join(base, 'core'); const uploads = path.join(core, 'adjuntos-movil'); const cwd = path.join(base, 'proyecto');
  fs.mkdirSync(uploads, { recursive: true }); fs.mkdirSync(cwd, { recursive: true });
  return { base, core, uploads, cwd };
}

test('an uploaded picture is refused until the PC registers it, then it is copied into the chat', () => {
  const t = place();
  try {
    const jpg = path.join(t.uploads, '1797633125874-72802cb0.jpg'); fs.writeFileSync(jpg, JPEG);
    const gif = path.join(t.uploads, '1797633125875-72802cb1.gif'); fs.writeFileSync(gif, GIF);
    assert.throws(() => placeAttachments([jpg], t.cwd, { internalDir: t.core }), /archivo interno de Orb/);
    registerOwnImage(jpg); registerOwnImage(gif);
    const placed = placeAttachments([jpg, gif], t.cwd, { internalDir: t.core });
    assert.deepEqual(placed.map((f) => f.name), ['1797633125874-72802cb0.jpg', '1797633125875-72802cb1.gif']);
    for (const f of placed) assert.ok(f.path.startsWith(t.cwd) && fs.existsSync(f.path));
  } finally { fs.rmSync(t.base, { recursive: true, force: true }); }
});

test('registering does not open anything else: a non-image and a replaced file stay refused', () => {
  const t = place();
  try {
    const fake = path.join(t.uploads, '1797633125876-72802cb2.jpg'); fs.writeFileSync(fake, 'not a picture');
    registerOwnImage(fake);
    assert.throws(() => placeAttachments([fake], t.cwd, { internalDir: t.core }), /archivo interno de Orb/);
    const jpg = path.join(t.uploads, '1797633125877-72802cb3.jpg'); fs.writeFileSync(jpg, JPEG);
    registerOwnImage(jpg);
    fs.renameSync(jpg, `${jpg}.old`); fs.writeFileSync(jpg, JPEG); // another file under the same name
    assert.throws(() => placeAttachments([jpg], t.cwd, { internalDir: t.core }), /archivo interno de Orb/);
    const sibling = path.join(t.core, 'orb.json'); fs.writeFileSync(sibling, '{}');
    assert.throws(() => placeAttachments([sibling], t.cwd, { internalDir: t.core }), /archivo interno de Orb/);
  } finally { fs.rmSync(t.base, { recursive: true, force: true }); }
});

test('the remote door registers the pictures only after the guard has accepted the call', () => {
  const src = fs.readFileSync(new URL('../src/engine/transport/remote.mjs', import.meta.url), 'utf8');
  const guard = src.indexOf('if (why) return deny(why);'); const reg = src.indexOf('registerOwnImage(f)');
  assert.ok(guard > 0 && reg > guard && reg - guard < 600);
});
