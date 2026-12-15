// An agent asks for a secret naming one command. The value is typed (or opened from the vault) on this PC's card and the
// ENGINE runs the command with it: the agent gets the output with the value hidden, never the value nor anything that
// opens it. Nothing of it reaches the chat, the log or a phone, and locking Orb leaves nothing waiting or running.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Master, FREE_TRIES } from '../src/domain/security/master.mjs';
import { createSecretRequests, guardOf, MASTER_CHECKS, MASTER_CHECKS_MS } from '../src/engine/security/agent-secrets.mjs';
import { createMasker, runWithSecret, commandLine, checkCommand, folderInside } from '../src/engine/security/agent-command.mjs';
import { allowed, needsUnlock, freshPurpose, principalOf, METHODS } from '../src/domain/security/permissions.mjs';
import { tempHome, startEngine } from './helpers.mjs';
import { FRESH_ACTIONS } from '../src/ui/lib/core-access.js';

const VALUE = 'ghp_SecretoDePrueba123';
const MASTER = 'contraseña-maestra-de-prueba';

function folder(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orb-secreto-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  return dir;
}
function setup(t, { askMs, now, password = true, guard = () => ({ decision: 'allow', reason: 'ok' }), permission = 'auto' } = {}) {
  const items = []; const lines = []; const events = []; const ran = [];
  const vault = new Map(); let unlocked = true;
  const need = (token) => { if (!unlocked || token !== 'permiso') throw new Error('locked'); };
  const master = {
    unlocked: () => unlocked, hasPassword: () => password, agentHas: (n) => vault.has(n), isPassword: async (v) => v === MASTER,
    agentGet: (token, n) => { need(token); return vault.get(n) ?? null; },
    agentSet: (token, n, v) => { need(token); vault.set(n, v); }
  };
  const chat = { id: 's1', kind: 'chat', agent: 'claude', cwd: null, project: 'demo', permission };
  const sessions = { addItem: (...a) => items.push(a), get: () => chat };
  let secrets = null;
  // stopped before its folder goes (the hooks run in the order they were added)
  t.after(() => secrets?.wipe('stopped'));
  chat.cwd = folder(t);
  secrets = createSecretRequests({ sessions, master: () => master, emit: (e, p) => events.push([e, p]), log: (l) => lines.push(l), askMs, now, guard, run: (o) => { ran.push(o); return runWithSecret(o); } });
  return { secrets, chat, cwd: chat.cwd, items, lines, events, vault, ran, master };
}
const node = (code, extra = {}) => ({ name: 'GITHUB_TOKEN', reason: 'Para publicar la release', program: process.execPath, args: ['-e', code], env: 'GITHUB_TOKEN', ...extra });
const answerLast = (s, extra) => s.secrets.answer({ id: s.secrets.pending().at(-1).id, ...extra });

test('secretos: la tarjeta enseña el comando, Orb lo ejecuta y el agente solo recibe la salida tapada', async (t) => {
  const s = setup(t);
  const { secrets, chat, cwd } = s;
  const code = 'const v = process.env.GITHUB_TOKEN; console.log("v=" + v + " largo=" + v.length); console.error(Buffer.from(v).toString("base64")); process.stdout.write(Buffer.from(v).toString("hex"))';
  const asked = secrets.request(chat, node(code));
  const [card] = secrets.pending();
  assert.deepEqual({ ...card, id: undefined }, { id: undefined, session: 's1', agent: 'claude', name: 'GITHUB_TOKEN', reason: 'Para publicar la release', saved: false, canSave: true, command: commandLine(process.execPath, ['-e', code]), program: card.program, cwd, env: 'GITHUB_TOKEN', minutes: 5, warning: '' });
  assert.equal(path.resolve(card.program).toLowerCase(), path.resolve(process.execPath).toLowerCase());
  assert.equal(s.events[0][0], 'secret:request');
  await assert.rejects(secrets.answer({ id: card.id, value: '' }), /Escribe la clave/);
  await assert.rejects(secrets.answer({ id: card.id, value: MASTER, save: true, unlock: 'permiso' }), /contraseña maestra/);
  assert.equal(s.vault.size, 0);
  assert.equal(secrets.pending().length, 1, 'la petición sigue esperando');
  assert.equal(await secrets.answer({ id: card.id, value: VALUE, save: true, unlock: 'permiso' }), true);
  assert.equal(s.vault.get('GITHUB_TOKEN'), VALUE);
  await assert.rejects(secrets.answer({ id: card.id, value: VALUE }), /ya no está activa/, 'una petición se responde una vez');
  const text = await asked;
  assert.match(text, /Código de salida: 0/);
  assert.match(text, /v=\[secreto\] largo=22/);
  for (const form of [VALUE, Buffer.from(VALUE).toString('base64'), Buffer.from(VALUE).toString('hex')]) assert.ok(!text.includes(form), text);
  assert.doesNotMatch(text, /orbsec|identificador/, 'nada que canjear');
  assert.ok(!JSON.stringify([s.items, s.lines, s.events]).includes(VALUE), 'ni en el chat, ni en el registro, ni en los eventos');
  // The saved one, on stdin.
  const second = secrets.request(chat, node('process.stdin.on("data", (d) => process.stdout.write("leído " + d))', { env: undefined, stdin: true }));
  assert.equal(secrets.pending()[0].saved, true);
  assert.equal(secrets.pending()[0].env, null);
  await assert.rejects(answerLast(s, { saved: true, unlock: 'otro' }), /contraseña maestra/);
  await answerLast(s, { saved: true, unlock: 'permiso' });
  assert.match(await second, /leído \[secreto\]/);
  const third = secrets.request(chat, node('0', { name: 'OTRA' }));
  await assert.rejects(answerLast(s, { saved: true, unlock: 'permiso' }), /ninguna clave guardada/);
  secrets.decline({ id: secrets.pending()[0].id });
  assert.match(await third, /rechazado/);
});

test('secretos: el entorno del comando es limpio y sin contraseña maestra solo vale la clave escrita', async (t) => {
  process.env.ORB_ALGO_DE_PRUEBA = 'x';
  t.after(() => { delete process.env.ORB_ALGO_DE_PRUEBA; });
  const s = setup(t, { password: false });
  const asked = s.secrets.request(s.chat, node('console.log("orb=" + process.env.ORB_ALGO_DE_PRUEBA + " cwd=" + process.cwd())'));
  const [card] = s.secrets.pending();
  assert.equal(card.canSave, false);
  assert.equal(card.saved, false);
  await assert.rejects(s.secrets.answer({ id: card.id, value: VALUE, save: true }), /hace falta una contraseña maestra/);
  await s.secrets.answer({ id: card.id, value: VALUE });
  const text = await asked;
  assert.match(text, /orb=undefined/);
  assert.ok(text.includes(`cwd=${s.cwd}`), text);
});

test('secretos: pedidos que no valen y comandos que el guardián no deja', async (t) => {
  const s = setup(t);
  const { secrets, chat, cwd } = s;
  const bad = async (patch, re, who = chat) => assert.rejects(async () => secrets.request(who, { ...node('0'), ...patch }), re, JSON.stringify(patch));
  await bad({ name: 'a b' }, /Nombre no válido/);
  await bad({ reason: '' }, /para qué/);
  await bad({}, /chat/, null);
  await bad({ program: '' }, /Comando no válido/);
  await bad({ args: 'x y' }, /Comando no válido/);
  await bad({ args: ['uno\nrm -rf /'] }, /Comando no válido/);
  await bad({ args: [`ver${String.fromCharCode(0x202e)}txt`] }, /Comando no válido/);
  await bad({ env: undefined }, /env .* o stdin/);
  await bad({ stdin: true }, /env .* o stdin/);
  await bad({ env: 'NODE_OPTIONS' }, /no sirve para una clave/);
  await bad({ env: 'Path' }, /no sirve para una clave/);
  await bad({ timeout_minutes: 11 }, /entre 1 y 10/);
  await bad({ cwd: '..' }, /dentro de la carpeta/);
  await bad({ cwd: os.homedir() }, /dentro de la carpeta/);
  await bad({ cwd: 'no-existe' }, /dentro de la carpeta/);
  await bad({ program: 'orb-programa-que-no-existe' }, /No se encuentra/);
  await bad({ program: './aqui' }, /No se encuentra/);
  await bad({}, /solo lectura/, { ...chat, permission: 'leer' });
  // a junction inside the folder that leads out of it
  const out = folder(t);
  fs.symlinkSync(out, path.join(cwd, 'fuera'), 'junction');
  await bad({ cwd: 'fuera' }, /dentro de la carpeta/);
  fs.rmSync(path.join(cwd, 'fuera'));
  fs.mkdirSync(path.join(cwd, 'dentro'));
  assert.equal(folderInside(cwd, 'dentro'), path.join(cwd, 'dentro'));
  assert.deepEqual(secrets.pending(), []);
  assert.equal(checkCommand('gh', ['a'.repeat(20_000)]), null);
  // refused by the guard
  const no = setup(t, { guard: () => ({ decision: 'deny', reason: 'motivo del guardián' }) });
  await assert.rejects(async () => no.secrets.request(no.chat, node('0')), /Orb no permite ese comando: motivo del guardián/);
  assert.deepEqual(no.secrets.pending(), []);
  // asked: shown on the card
  const ask = setup(t, { guard: () => ({ decision: 'ask', reason: 'publica en internet' }) });
  ask.secrets.request(ask.chat, node('0'));
  assert.equal(ask.secrets.pending()[0].warning, 'publica en internet');
});

test('secretos: el guardián de verdad juzga el comando como cualquiera del chat', (t) => {
  const dir = folder(t);
  const chat = { id: 's1', permission: 'auto', cwd: dir, project: 'demo' };
  assert.equal(guardOf(chat, { line: commandLine('node', ['-e', '0']), cwd: dir }).decision, 'allow');
  assert.equal(guardOf(chat, { line: commandLine('sudo', ['gh', 'auth']), cwd: dir }).decision, 'deny');
  assert.equal(guardOf({ ...chat, permission: 'preguntar' }, { line: commandLine('gh', ['auth', 'status']), cwd: dir }).decision, 'ask');
});

test('secretos: lo que cambia mientras la tarjeta espera para el comando, sin gastar el permiso', async (t) => {
  const s = setup(t);
  const asked = s.secrets.request(s.chat, node('0'));
  s.chat.permission = 'leer';
  await assert.rejects(answerLast(s, { value: VALUE, save: true, unlock: 'permiso' }), /solo lectura/);
  assert.match(await asked, /solo lectura/);
  assert.equal(s.vault.size, 0);
  assert.equal(s.ran.length, 0);
});

test('secretos: sin respuesta, demasiadas, al bloquear Orb o cerrar el chat no queda nada esperando ni en marcha', async (t) => {
  // The card's timers are unref'd (in Orb the engine's server keeps the process alive): here nothing else would.
  const alive = setInterval(() => {}, 1_000); t.after(() => clearInterval(alive));
  const quick = setup(t, { askMs: 50 });
  assert.match(await quick.secrets.request(quick.chat, node('0')), /no ha respondido/);
  const s = setup(t);
  // a command with a child of its own that holds the output open: the whole tree has to go
  const forever = 'require("child_process").spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "inherit" }); setInterval(() => {}, 1000)';
  const waiting = [1, 2, 3].map(() => s.secrets.request(s.chat, node(forever)));
  await assert.rejects(async () => s.secrets.request(s.chat, node('0')), /varias claves/);
  await s.secrets.answer({ id: s.secrets.pending()[0].id, value: VALUE });
  await assert.rejects(async () => s.secrets.request(s.chat, node('0')), /varias claves/, 'la que está en marcha cuenta');
  s.secrets.wipe();
  assert.match(await waiting[0], /detenido el comando porque se ha bloqueado/);
  for (const w of waiting.slice(1)) assert.match(await w, /bloqueado/);
  assert.deepEqual(s.secrets.pending(), []);
  const running = s.secrets.request(s.chat, node(forever));
  const other = s.secrets.request({ ...s.chat, id: 's2' }, node('0'));
  await s.secrets.answer({ id: s.secrets.pending()[0].id, value: VALUE });
  s.secrets.closeSession('s1');
  assert.match(await running, /parado o cerrado el chat/);
  assert.equal(s.secrets.pending().length, 1, 'el otro chat sigue');
  s.secrets.wipe('stopped');
  assert.match(await other, /cerrando/);
});

test('secretos: el comando tiene un tiempo y una salida acotados', async (t) => {
  const cwd = folder(t);
  const run = (program, args, timeoutMs) => runWithSecret({ program, args, cwd, envName: 'X', secret: VALUE, timeoutMs }).done;
  assert.equal((await run(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], 300)).stopped, 'timeout');
  const r = await run(process.execPath, ['-e', 'process.stdout.write("principio " + "x".repeat(300000) + process.env.X + " final")'], 30_000);
  assert.ok(r.stdout.length < 45_000, String(r.stdout.length));
  assert.ok(r.stdout.startsWith('principio') && r.stdout.endsWith('[secreto] final'));
  assert.ok((await run(path.join(cwd, 'no.exe'), [], 1000)).error);
});

// Through the masker in chunks of `size` bytes.
function masked(secret, data, size) {
  const out = []; const m = createMasker(secret, (b) => out.push(Buffer.from(b)));
  for (let i = 0; i < data.length; i += size) m.push(data.subarray(i, i + size));
  m.end();
  return Buffer.concat(out);
}

test('secretos: la clave se tapa en todas sus formas, también partida entre trozos', () => {
  const secret = 'p@ss w0rd/ñ+"fin\\?';
  const raw = Buffer.from(secret, 'utf8'); const wide = Buffer.from(secret, 'utf16le');
  const url = encodeURIComponent(secret);
  const forms = {
    tal: raw, utf16: wide, hex: Buffer.from(raw.toString('hex')), HEX: Buffer.from(raw.toString('hex').toUpperCase()),
    url: Buffer.from(url), urlMinus: Buffer.from(url.replace(/%[0-9A-F]{2}/g, (x) => x.toLowerCase())),
    formulario: Buffer.from(new URLSearchParams({ k: secret }).toString().slice(2)),
    todoPorciento: Buffer.from(raw.toString('hex').replace(/../g, '%$&')),
    json: Buffer.from(JSON.stringify(secret).slice(1, -1)),
    base64: Buffer.from(raw.toString('base64')), base64url: Buffer.from(raw.toString('base64url')),
    base64utf16: Buffer.from(wide.toString('base64'))
  };
  for (const [name, form] of Object.entries(forms)) {
    for (const size of [1, 3, 7, 4096]) {
      const out = masked(secret, Buffer.concat([Buffer.from('antes '), form, Buffer.from(' después')]), size).toString('utf8');
      assert.equal(out, 'antes [secreto] después', `${name} en trozos de ${size}`);
    }
  }
  // base64 of longer data with the value at each of its three alignments, and at the end of it
  for (const prefix of ['', 'u', 'us', 'usuario:']) {
    for (const suffix of ['', ':', ':resto de la línea']) {
      for (const encoding of ['base64', 'base64url']) {
        const whole = Buffer.from(`${prefix}${secret}${suffix}`).toString(encoding);
        const out = masked(secret, Buffer.from(whole), 5).toString();
        assert.match(out, /\[secreto\]/, `${prefix}|${suffix}`);
        // what stays visible holds no run of the value
        for (const piece of out.split('[secreto]')) for (let skip = 0; skip < 4; skip++) assert.ok(!Buffer.from(piece.slice(skip), 'base64').toString().includes(secret.slice(1, 6)), `${prefix}|${suffix}: ${out}`);
      }
    }
  }
  // overlapping finds are one mask
  assert.equal(masked('abab', Buffer.from('x abababab y'), 3).toString(), 'x [secreto] y');
  const random = crypto.randomBytes(24).toString('base64');
  assert.equal(masked(random, Buffer.from(`${random} y ${random.slice(0, 10)}`), 11).toString(), `[secreto] y ${random.slice(0, 10)}`);
  assert.equal(masked('abcdef', Buffer.from('xxabcdefyy abcdef'), 5).toString(), 'xx[secreto]yy [secreto]');
});

test('secretos: solo desde este PC, y guardar o usar la guardada pide la contraseña', () => {
  const phone = principalOf({ device: { id: 1, kind: 'phone' } });
  const browser = principalOf({ device: { id: 2, kind: 'browser' } });
  for (const m of ['secrets.pending', 'secrets.answer', 'secrets.decline']) {
    assert.equal(METHODS[m], 'pc');
    assert.ok(!allowed(phone, m) && !allowed(browser, m), `${m}: nunca desde un dispositivo enlazado`);
  }
  assert.ok(needsUnlock('secrets.answer', { save: true }));
  assert.ok(needsUnlock('secrets.answer', { saved: true }));
  assert.ok(!needsUnlock('secrets.answer', { value: 'x' }));
});

// Saving the secret in the vault or using the saved one asks for the master password EVERY time: the window's 5-minute
// token does not open it, and the token for it opens it once.
test('secretos: guardar o usar la guardada pide la contraseña cada vez (token de un solo uso)', async () => {
  assert.equal(freshPurpose('secrets.answer', { save: true }), 'secretSave');
  assert.equal(freshPurpose('secrets.answer', { saved: true }), 'secretSaved');
  assert.equal(freshPurpose('secrets.answer', { value: 'x' }), null);
  assert.ok(FRESH_ACTIONS.includes('secretSave') && FRESH_ACTIONS.includes('secretSaved'), 'la ventana no reutiliza su desbloqueo');
  const t = tempHome();
  const e = await startEngine(t.home);
  const PASS = 'una frase larga de prueba';
  try {
    const { unlock } = await e.call('master.create', { password: PASS });
    await assert.rejects(e.call('secrets.answer', { id: 1, value: 'x', save: true, unlock }), /contraseña maestra/, 'el token de 5 min no vale');
    await assert.rejects(e.call('secrets.answer', { id: 1, saved: true, unlock }), /contraseña maestra/);
    const other = (await e.call('master.unlock', { password: PASS, purpose: 'secretSave' })).unlock;
    await assert.rejects(e.call('secrets.answer', { id: 1, saved: true, unlock: other }), /contraseña maestra/, 'el de guardar no sirve para usar');
    const fresh = (await e.call('master.unlock', { password: PASS, purpose: 'secretSaved' })).unlock;
    await assert.rejects(e.call('secrets.answer', { id: 1, saved: true, unlock: fresh }), /ya no está activa/, 'pasa la contraseña (no hay petición)');
    await assert.rejects(e.call('secrets.answer', { id: 1, saved: true, unlock: fresh }), /contraseña maestra/, 'un token, una vez');
  } finally { await e.stop(); t.cleanup(); }
});

// The card refuses the master password. The vault checks it without counting a wrong try (a secret that is not the
// password must not bring the unlock's waits) and only while its data key is open.
test('secretos: la bóveda dice si un valor es la contraseña maestra sin contar intentos', async (t) => {
  const dir = folder(t);
  const PASS = 'una frase larga de prueba';
  const m = new Master(dir, { secret: crypto.randomBytes(32) });
  m.openWithMachine();
  assert.equal(await m.isPassword(PASS), false, 'sin contraseña creada');
  await m.create(PASS);
  for (let i = 0; i < FREE_TRIES + 2; i++) assert.equal(await m.isPassword(`otro-valor-${i}`), false);
  assert.equal(await m.isPassword(PASS), true);
  assert.equal((await m.verify(PASS)).ok, true, 'ningún intento contado: la contraseña sigue entrando sin esperas');
});

// The master-password check counts no try, so typed values are checked a few at a time at most: a script answering cards
// in a loop cannot use the card to guess the master password.
test('secretos: la comprobación de la contraseña maestra en la tarjeta tiene un límite de ritmo', async (t) => {
  let clock = 1_000_000;
  const s = setup(t, { now: () => clock });
  const { secrets, chat } = s;
  for (let i = 0; i < MASTER_CHECKS; i++) {
    const asked = secrets.request(chat, node('0'));
    assert.equal(await answerLast(s, { value: `intento-${i}` }), true);
    await asked;
  }
  const asked = secrets.request(chat, node('0'));
  const [card] = secrets.pending();
  await assert.rejects(secrets.answer({ id: card.id, value: MASTER }), /Espera unos minutos/, 'sin decir si era la contraseña');
  await assert.rejects(secrets.answer({ id: card.id, value: 'otro' }), /Espera unos minutos/);
  assert.equal(secrets.pending().length, 1, 'la petición sigue esperando');
  clock += MASTER_CHECKS_MS;
  await assert.rejects(secrets.answer({ id: card.id, value: MASTER }), /contraseña maestra/);
  assert.equal(await secrets.answer({ id: card.id, value: 'ya-vale' }), true);
  await asked;
});
