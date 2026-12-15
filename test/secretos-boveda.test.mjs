// The secrets an agent may ask for (vault ids agent/<NAME>) open with the master password only: this PC's own key,
// Windows Hello, a phone's approval and the recovery code open everything else they opened before, never these.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Master } from '../src/domain/security/master.mjs';
import { mobileMayApprove, needsPassword, SECRET_PURPOSES, HELLO_PURPOSES } from '../src/domain/security/permissions.mjs';
import { canUseHello } from '../src/ui/lib/core-access.js';
import { tempHome, startEngine } from './helpers.mjs';

const PASS = 'una frase larga de prueba';
const NEXT = 'otra frase larga de prueba';
const VALUE = 'ghp_SecretoDePrueba123';
const CODE = 'ABCD-EFGH-JKLM-NPQR-STUV-WXYZ-2345-6789';

async function tokenFor(m, password, purpose) {
  assert.equal((await m.verify(password, 'pc', { agent: true })).ok, true);
  return m.issue(purpose).unlock;
}
const save = async (m, password, name, value) => m.agentSet(await tokenFor(m, password, SECRET_PURPOSES.save), name, value);
const read = async (m, password, name) => m.agentGet(await tokenFor(m, password, SECRET_PURPOSES.saved), name);
function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-agente-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('boveda: con la llave de este PC sola no se lee una clave de agente', async (t) => {
  const dir = folder(t); const secret = crypto.randomBytes(32);
  const owner = new Master(dir, { secret }); owner.openWithMachine();
  await assert.rejects(async () => owner.agentSet('nada', 'TOKEN', VALUE), 'sin contraseña no se guarda');
  await owner.create(PASS);
  await save(owner, PASS, 'TOKEN', VALUE);
  // Another program of this Windows user: the same files, opened with this PC's secret.
  const other = new Master(dir, { secret });
  assert.equal(other.openWithMachine(), true);
  assert.throws(() => other.get('agent/TOKEN'));
  assert.throws(() => other.set('agent/TOKEN', 'otro'));
  assert.deepEqual(other.ids('agent/'), []);
  assert.ok(!other.ids('').some((id) => id.startsWith('agent/')));
  assert.throws(() => other.agentGet('f'.repeat(48), 'TOKEN'));
  assert.throws(() => other.issue(SECRET_PURPOSES.saved), 'sin contraseña no hay permiso');
  assert.equal(other.agentHas('TOKEN'), true, 'solo sabe que existe');
  // A token made without asking for the key, or for something else, opens nothing.
  await other.verify(PASS);
  const plain = other.issue(SECRET_PURPOSES.saved).unlock;
  assert.throws(() => other.agentGet(plain, 'TOKEN'));
  assert.throws(() => owner.agentGet(plain, 'TOKEN'));
  const once = await tokenFor(owner, PASS, SECRET_PURPOSES.saved);
  assert.equal(owner.agentGet(once, 'TOKEN'), VALUE);
  assert.throws(() => owner.agentGet(once, 'TOKEN'), 'un solo uso');
  const locked = await tokenFor(owner, PASS, SECRET_PURPOSES.saved);
  owner.lock();
  assert.throws(() => owner.agentGet(locked, 'TOKEN'), 'al bloquear no queda nada');
});

test('boveda: cambiar la contraseña las conserva; olvidarla o empezar de cero las borra y lo dice', async (t) => {
  const dir = folder(t); const copy = path.join(dir, 'copia-clave.json');
  const m = new Master(dir, { secret: crypto.randomBytes(32) }); m.openWithMachine();
  await m.create(PASS);
  assert.equal((await m.setCode({ code: CODE, password: PASS, copy })).ok, true);
  await save(m, PASS, 'TOKEN', VALUE);
  assert.deepEqual(await m.change(PASS, NEXT), { ok: true });
  assert.equal(await read(m, NEXT, 'TOKEN'), VALUE);
  const forgot = await m.forgot(PASS, { code: CODE, copy });
  assert.deepEqual(forgot.lost, ['TOKEN']);
  assert.equal(m.agentHas('TOKEN'), false);
  assert.equal(await read(m, PASS, 'TOKEN'), null);
  await save(m, PASS, 'OTRA', VALUE);
  assert.deepEqual((await m.reset(NEXT)).lost, ['OTRA']);
  assert.equal(m.agentHas('OTRA'), false);
});

test('motor: ni el móvil, ni Windows Hello, ni el código de recuperación abren una clave de agente', async () => {
  for (const params of [{ save: true }, { saved: true }]) {
    assert.equal(needsPassword('secrets.answer', params), true);
    assert.equal(mobileMayApprove('secrets.answer', params, {}), false);
  }
  for (const p of Object.values(SECRET_PURPOSES)) { assert.ok(!HELLO_PURPOSES.includes(p)); assert.equal(canUseHello(p), false); }
  const t = tempHome();
  const e = await startEngine(t.home);
  try {
    await e.call('master.create', { password: PASS });
    const made = await e.call('backup.recovery', { password: PASS });
    assert.match(made.code, /^[A-Z2-9-]{32,}$/);
    for (const purpose of Object.values(SECRET_PURPOSES)) {
      await assert.rejects(e.call('master.unlock', { code: made.code, purpose }), /solo se abren con la contraseña maestra/);
      assert.match((await e.call('master.unlock', { password: PASS, purpose })).unlock, /^[0-9a-f]{48}$/);
    }
    assert.ok((await e.call('master.unlock', { code: made.code })).unlock, 'para lo demás el código sigue valiendo');
  } finally { await e.stop(); t.cleanup(); }
});

test('motor: al quedarse sin las claves guardadas, Orb dice cuáles', async () => {
  const t = tempHome();
  const secret = crypto.randomBytes(32);
  let e = await startEngine(t.home, { secret: secret.toString('hex') });
  try {
    await e.call('master.create', { password: PASS });
    const made = await e.call('backup.recovery', { password: PASS });
    await e.stop();
    const m = new Master(path.join(t.home, 'core', 'secretos'), { secret }); m.openWithMachine();
    await save(m, PASS, 'GITHUB_TOKEN', VALUE);
    m.close();
    e = await startEngine(t.home, { secret: secret.toString('hex') });
    await e.call('master.forgot', { code: made.code, password: NEXT, confirm: true });
    await e.stop(); e = null;
    const db = fs.readFileSync(path.join(t.home, 'core', 'datos', 'orb.db'));
    const wal = path.join(t.home, 'core', 'datos', 'orb.db-wal');
    const text = Buffer.concat([db, fs.existsSync(wal) ? fs.readFileSync(wal) : Buffer.alloc(0)]).toString('utf8');
    assert.match(text, /Se han borrado las claves guardadas para los agentes \(GITHUB_TOKEN\)/);
    assert.ok(!text.includes(VALUE));
  } finally { await e?.stop(); t.cleanup(); }
});
