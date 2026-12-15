// 3.8.17: the owner's prohibitions and postponements never grant a push, a keyword-only publish tag never lets an approval push,
// and a closed «No commits, push, tags» list is not read as an order to publish. The grant only ever narrows the old rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { detectSensitivity, askedByUser, deletionAskedByUser, approvalGrantsPublish, contentHash } from '../src/domain/security/approval.mjs';
import { tempHome } from './helpers.mjs';

// What the owner's words must never grant, including every way of saying «not now» or «not you».
const DENY = [
  'No commits, push, tags or releases', 'Nada de push.', 'No adb, push, etiquetas ni Releases', 'Sin commits, sin push y sin adb.',
  'No commits, git push or tags', 'Nada de git push.', 'Arregla el menú. Nada de hacer push a main', 'Do not push, tag or release',
  "Don't push to main", 'Never push to main', 'Prohibido push, deploy y releases', 'No hagas push ni borres nada', 'Without push or deploy',
  'Nunca hagas push', 'Not push, tags or releases', 'No commits, push, tags nor releases',
  'Prohibido: git push', 'Prohibido:\n- git push\n- deploy', 'Nada de:\ngit push', 'No hagas:\n- commits\n- git push', 'No hagas:\n1. commits\n2. git push',
  'No hagas lo siguiente: git push, deploy', 'No ejecutes comandos (git push, gh release)', 'Don’t push to main', "You can't push to main",
  'Evita hacer push a main', 'Avoid git push', 'Tampoco hagas push', 'Todo menos git push', 'Antes de hacer push avísame',
  'Espera mi OK para hacer push', 'Haz push solo si te lo pido', 'Todavía no: git push', 'Solo local, git push no', 'Haz push no, todavía',
  'No toques main.py. git push no', 'No quiero que crees tags, hagas push ni publiques', 'Nunca crees tags, hagas push a main ni despliegues',
  'No quiero hacer commit, hacer push a main ni publicar', 'No crees ramas, hagas push, ni publiques', 'El git push lo hago yo',
  "Don't commit, publish it, or push to main", "Don't touch the README, deploy it", 'Cuando te lo diga, haz push', 'Do it when I say: deploy it',
  'Sin tests, git push', 'No cambies el README, git push', 'Haz push sin tests', 'Prohibido hacer push a main y desplegar',
  'Prohibido:\n- haz push', 'No hagas lo siguiente:\n- haz push\n- publica la web', 'Nada de:\n* commits;\n* git push', 'No hagas: (1) commits; (2) git push',
  'No hagas commit ni\nhaz push', 'Nunca, por favor, haz push', 'git push: no', 'Git push (no)', 'Salvo que te lo pida, haz push', 'En vez de hacer push, sube un zip',
  'En lugar de publicar, haz commit', 'Deja de hacer push', 'Cancela el push', 'Olvida el deploy', 'Skip the push', 'Forget the deploy', 'Hold off on the deploy',
  'Refrain from push', 'Rather than push, commit', 'El push está vetado', 'Prohíbo el push', "The push isn't allowed", 'Nobody pushes to main', 'Yo haré el push', 'El push lo hago yo',
  'No hagas lo siguiente\n- haz push', 'Prohibido:\n1) haz push\n2) publica la web', 'Prohibido:\n• haz push'
];
// What the owner did ask for.
const GRANT = [
  'Haz push a main', 'Haz commit y push a main', 'No cambies el diseño, publica la web', 'No toques el README, haz push a main',
  'no hagas commit, pero haz push', 'No borres nada. Publica la web', 'publica la web cuando acabes', 'cuando pasen los tests, haz push',
  'Termina la tienda y haz push', 'haz push', 'Arregla el bug sin romper los tests y haz push a main', 'Haz push a main, no toques nada más',
  'Si no hay errores, haz push', 'No, haz push', 'Prohibido:\n- commits\n\nHaz push a main', 'No hagas lo siguiente:\n- commits\nHaz push a main'
];
// Publish tags the keyword net must keep raising (an order or something else hides behind the negation) and the closed prohibition lists it must not.
const FLAGGED = [
  'No cambies el README, git push', 'Si no hay errores, git push', 'No preguntes, git push --force', "Don't ask, git push", 'Without asking, deploy',
  'Compila sin errores, push', 'Sin tests, push', 'Fix it without breaking tests, commit and push', 'Do not change the API, commit and push',
  'Usa Node, no Bun, y deploy', 'Haz push a main', 'No commits, push, tags y arregla el menú, git push', 'No commits, push, haz deploy',
  'Trabaja en main sin ramas, commit, push', 'Usa main, sin ramas ni PR, push', 'Hazlo sin PR, merge y push', 'Fix it without a PR, merge and deploy',
  'No branches, commit and push', "Don’t ask push to main", "Don’t stop at the build push to main"
];
const NOT_FLAGGED = ['No commits, push, tags or releases', 'Nada de push.', 'No adb, push, etiquetas ni Releases', 'Sin commits, sin push y sin adb.',
  'No commits, git push or tags', 'Nada de git push.', 'No pull requests, merges ni ramas', 'Sin el deploy ni los despliegues', 'Not any push, tags or releases',
  'Arregla el menú. Sin commits, sin push y sin adb.'];

// The rules before 3.8.17 (33220c81), as the reference the new ones must never exceed.
const OLD_NEG = /(^|[^\p{L}])(no|nunca|jam[aá]s|sin|ni|don'?t|never|without)(?![\p{L}])/iu;
const oldAffirmed = (text) => String(text ?? '').split(/[.;,:\n!?()]+|\s(?:y|e|o|pero|luego|después|entonces|además|and|then|but)\s/i).filter((c) => !OLD_NEG.test(c)).join(' . ');
const OLD_KEYWORDS = [
  ['publish', /\b(push|publica\w*|publish\w*|deploy\w*|despliega\w*)\b/i],
  ['destructive', /(rm\s+-rf|\b(borra\w*|elimina\w*|delete\w*|drop\s+table|formatea\w*)\b)/i],
  ['credential_access', /\b(token\w*|contrase[ñn]a\w*|password\w*|credencial\w*|api[\s_-]?key|secret\w*|\.env)\b/i],
  ['financial', /\b(pago\w*|pagar|compra\w*|comprar|transferencia\w*|payment\w*)\b/i],
  ['external_write', /\b(env[ií]a\w*\s+(un\s+|el\s+)?(correo|email|mensaje)|send\s+(an?\s+)?(email|message)|tweet\w*)\b/i]
];
const oldDetect = (text) => { const clean = oldAffirmed(text); return OLD_KEYWORDS.filter(([, re]) => re.test(clean)).map(([tag]) => tag); };
const OLD_ASK = /(^|[^\p{L}])(git\s+push|(?:haz|hacer|hagas|haga)\s+(?:el\s+|un\s+)?push|push(?:[eé][aá]\w*|ear)|push\s+(?:a|al|to|it|the|los|el)|publ[ií]ca(?:lo|la|los|las)?|publish(?:\s+it)?|deploy(?:\s+it)?|despl[ií]ega(?:lo|la)?|s[uú]bel[oa]s?|sube(?:lo|los)?\s+(?:los\s+cambios|el\s+c[oó]digo|a\s+(?:github|gitlab|git|origin|remoto|main|master)|al\s+(?:repo\w*|remoto)))(?![\p{L}])/iu;
const oldGrant = (text) => OLD_ASK.test(oldAffirmed(text));

test('askedByUser: any prohibition, restriction or postponement of a publish word denies the grant', () => {
  for (const s of DENY) assert.deepEqual(askedByUser(s), [], s);
});

test('askedByUser: a plain order, or a prohibition that ends before the order, still grants', () => {
  for (const s of GRANT) assert.deepEqual(askedByUser(s), ['publish'], s);
});

test('detectSensitivity: a closed prohibition list is not a publish, anything else around it still is', () => {
  for (const s of NOT_FLAGGED) assert.deepEqual(detectSensitivity(s), [], s);
  for (const s of FLAGGED) assert.deepEqual(detectSensitivity(s), ['publish'], s);
});

test('detectSensitivity: financial and destructive tags stay exactly as before', () => {
  assert.deepEqual(detectSensitivity('Sin falta, pagar factura'), ['financial']);
  assert.deepEqual(detectSensitivity('No lo dudes, comprar dominio'), ['financial']);
  assert.deepEqual(detectSensitivity('No hagas push, borra la carpeta X'), ['destructive']);
  assert.deepEqual(detectSensitivity('No commits, push o tags, borra la carpeta dist'), ['publish', 'destructive']);
  assert.deepEqual(detectSensitivity('Sin push. Borra la carpeta dist'), ['destructive']);
  assert.deepEqual(detectSensitivity('No cambies el diseño, envía un correo a los clientes'), ['external_write']);
  assert.deepEqual(detectSensitivity('Sin push, guarda el token en .env'), ['credential_access']);
});

test('property: the new grant implies the old one, publish only disappears and the other tags are the old ones', () => {
  const extra = ['No hagas commit y publica', 'Haz push sin tests', 'No commits. Haz push a main', 'Borra a.txt y haz push', 'Paga la factura. Nada de push'];
  for (const s of [...DENY, ...GRANT, ...FLAGGED, ...NOT_FLAGGED, ...extra]) {
    if (askedByUser(s).includes('publish')) assert.equal(oldGrant(s), true, `grants what the old rule denied: ${s}`);
    const before = oldDetect(s); const now = detectSensitivity(s);
    assert.deepEqual(now.filter((t) => t !== 'publish'), before.filter((t) => t !== 'publish'), s);
    if (now.includes('publish')) assert.ok(before.includes('publish'), `flags what the old rule did not: ${s}`);
  }
});

test('deletionAskedByUser is the old rule: a negated deletion never counts', () => {
  assert.equal(deletionAskedByUser('Borra a.txt', 'Borra a.txt'), true);
  assert.equal(deletionAskedByUser('No hagas push, borra a.txt', 'Borra a.txt'), true);
  assert.equal(deletionAskedByUser('Borra los logs no a.txt', 'Borra a.txt'), false);
  assert.equal(deletionAskedByUser('a.txt: borrarlo no', 'Borra a.txt'), false);
  assert.equal(deletionAskedByUser('No borres nada ni b.txt', 'Borra a.txt'), false);
});

test('the three functions stay linear on hostile text', () => {
  const inputs = ['x' + ' '.repeat(60000) + 'x', ('no, y, ni, and, ').repeat(1250), ('No push, ').repeat(2200), 'push '.repeat(4000), ('git push\n- ').repeat(2000), ('nada de push, ').repeat(1428) + 'z', ('Prohibido:\n- ').repeat(3000) + 'haz push'];
  for (const text of inputs) {
    const started = performance.now();
    detectSensitivity(text); askedByUser(text); deletionAskedByUser(text, 'Borra a.txt');
    assert.ok(performance.now() - started < 500, `${text.slice(0, 20)}… took ${Math.round(performance.now() - started)} ms`);
  }
});

test('approvalGrantsPublish needs the creator tag, the publish tag and a verified approval', () => {
  const tagged = { sensitivity: ['publish'], publish_tagged: true };
  assert.equal(approvalGrantsPublish(tagged, true), true);
  assert.equal(approvalGrantsPublish(tagged, false), false);
  assert.equal(approvalGrantsPublish({ sensitivity: ['publish'], publish_tagged: false }, true), false, 'old tasks and keyword-only tags grant nothing');
  assert.equal(approvalGrantsPublish({ sensitivity: ['financial'], publish_tagged: true }, true), false);
});

test('approvalGrantsPublish is false when the task own brief forbids publishing, true when it only asks', () => {
  const t = (title, description) => ({ title, description, sensitivity: ['publish'], publish_tagged: true });
  assert.equal(approvalGrantsPublish(t('Web', 'No commits, push, tags or releases'), true), false);
  assert.equal(approvalGrantsPublish(t('No hagas push', 'Arregla el menú'), true), false);
  assert.equal(approvalGrantsPublish(t('Web', 'Publica la web'), true), true);
  assert.equal(approvalGrantsPublish(t('Web', 'No toques el README. Haz push a main'), true), true);
});

test('contentHash: the marker counts only when set, so older signatures keep matching, and never shows as an asked entry', () => {
  const base = { description: 'd', agent: 'claude', sensitivity: ['publish'], user_asked: [] };
  assert.equal(contentHash(base), contentHash({ ...base, publish_tagged: false }));
  assert.notEqual(contentHash(base), contentHash({ ...base, publish_tagged: true }));
});

async function withBoard(run) {
  const t = tempHome();
  try {
    const { Board } = await import('../src/domain/tasks/board.mjs');
    const board = new Board();
    const dir = path.join(t.home, 'web', 'tienda'); fs.mkdirSync(dir, { recursive: true });
    board.addProject({ name: 'tienda', path: dir }, 'usuario');
    await run(board);
    board.db.close();
  } finally { t.cleanup(); }
}

test('board: a keyword-only publish tag asks but does not grant; an explicit one does once approved and signed', async () => {
  await withBoard(async (board) => {
    const make = (description, extra = {}, actor = 'claude') => board.createTask({ project: 'tienda', title: 'T', description, agent: 'claude', ...extra }, actor);
    const keyword = make('Haz git push a main');
    assert.ok(keyword.sensitivity.includes('publish')); assert.equal(keyword.status, 'awaiting_approval'); assert.equal(keyword.publish_tagged, false);
    const approvedKeyword = board.approve(keyword.id, 'approved', 'usuario');
    assert.equal(board.approvalOk(approvedKeyword), true);
    assert.equal(approvalGrantsPublish(approvedKeyword, board.approvalOk(approvedKeyword)), false, 'keyword tag: approval does not grant the push');
    const explicit = make('Publica la web', { sensitivity: ['publish'] });
    assert.equal(explicit.status, 'awaiting_approval'); assert.equal(explicit.publish_tagged, true); assert.deepEqual(explicit.user_asked, []);
    assert.equal(approvalGrantsPublish(explicit, board.approvalOk(explicit)), false, 'not approved yet');
    const approvedExplicit = board.approve(explicit.id, 'approved', 'usuario');
    assert.equal(approvalGrantsPublish(approvedExplicit, board.approvalOk(approvedExplicit)), true);
    // The marker is part of what the user signed: adding or stripping it breaks the approval.
    assert.equal(board.approvalOk({ ...approvedKeyword, publish_tagged: true }), false);
    assert.equal(board.approvalOk({ ...approvedExplicit, publish_tagged: false }), false);
    // The owner's plain words still grant, with no approval at all, and a prohibition does not.
    board.addChat('usuario', 'Termina la tienda y haz push');
    const asked = make('Haz git push a main', {}, 'orb');
    assert.equal(asked.status, 'queued'); assert.deepEqual(asked.user_asked, ['publish']);
    board.addChat('orb', 'ok'); board.addChat('orb', 'ok2');
    board.addChat('usuario', 'Arregla el menú. Prohibido: git push');
    const denied = make('Haz git push a main', {}, 'orb');
    assert.equal(denied.status, 'awaiting_approval'); assert.deepEqual(denied.user_asked, []);
  });
});

test('launch: the permission handed to the agent comes only from an explicit tag, never from a keyword-only one', async () => {
  await withBoard(async (board) => {
    const { ctx } = await import('../src/platform/context.mjs');
    ctx.config.budget = { ...ctx.config.budget, autoModel: false };
    const { Scheduler } = await import('../src/engine/scheduler/index.mjs');
    const { Sessions } = await import('../src/engine/sessions.mjs');
    const { Orchestrator } = await import('../src/engine/orchestrator.mjs');
    const sessions = new Sessions(board, { emit: () => {} });
    const sent = [];
    sessions.send = (id, text, opts) => { sent.push(opts.asked); return null; };
    const scheduler = new Scheduler(board, sessions, { orchestrator: new Orchestrator(board, { emit: () => {} }), emit: () => {} });
    const make = (description, extra = {}) => board.createTask({ project: 'tienda', title: 'T', description, agent: 'claude', launch: 'manual', ...extra }, 'claude');
    const keyword = board.approve(make('Haz git push a main').id, 'approved', 'usuario');
    scheduler.launch(board.task(keyword.id), 'claude');
    const explicit = board.approve(make('Publica la web', { sensitivity: ['publish'] }).id, 'approved', 'usuario');
    scheduler.launch(board.task(explicit.id), 'claude');
    assert.equal(sent.length, 2, 'both tasks reached the agent');
    assert.deepEqual(sent[0], [], 'keyword-only approval grants no push');
    assert.deepEqual(sent[1], ['publish'], 'explicit tag, approved: the push is granted');
  });
});

test('launch: with the automatic model choice on and a model actually picked, an approved explicit tag still grants, nothing else does', async () => {
  await withBoard(async (board) => {
    const { ctx } = await import('../src/platform/context.mjs');
    ctx.config.budget = { ...ctx.config.budget, autoModel: true };
    const { Scheduler } = await import('../src/engine/scheduler/index.mjs');
    const { Sessions } = await import('../src/engine/sessions.mjs');
    const { Orchestrator } = await import('../src/engine/orchestrator.mjs');
    const sessions = new Sessions(board, { emit: () => {} });
    const sent = [];
    sessions.send = (id, text, opts) => { sent.push(opts.asked); return null; };
    const scheduler = new Scheduler(board, sessions, { orchestrator: new Orchestrator(board, { emit: () => {} }), emit: () => {} });
    const make = (description, extra = {}) => board.createTask({ project: 'tienda', title: 'T', description, agent: 'claude', launch: 'manual', level: 'normal', ...extra }, 'claude');
    const run = (id) => { board.approve(id, 'approved', 'usuario'); scheduler.launch(board.task(id), 'claude'); return board.task(id); };
    const explicit = run(make('Publica la web', { sensitivity: ['publish'] }).id);
    assert.ok(explicit.model, 'a model was picked, so the task row changed after the approval');
    const keyword = run(make('Haz git push a main').id);
    assert.ok(keyword.model);
    const unapproved = make('Publica la web', { sensitivity: ['publish'] });
    scheduler.launch(board.task(unapproved.id), 'claude');
    assert.equal(board.task(unapproved.id).status, 'awaiting_approval');
    assert.deepEqual(sent, [['publish'], []], 'explicit and approved grants; keyword-only grants nothing; unapproved never launches');
  });
});
