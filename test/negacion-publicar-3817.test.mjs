// 3.8.17: a negation covers the whole enumeration it opens, and an approval grants a push only for an explicitly tagged task.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { detectSensitivity, askedByUser, deletionAskedByUser, approvalGrantsPublish } from '../src/domain/security/approval.mjs';
import { tempHome } from './helpers.mjs';

const FORBIDDEN = [
  'No commits, push, tags or releases', 'Nada de push.', 'No adb, push, etiquetas ni Releases', 'Sin commits, sin push y sin adb.',
  'No commits, git push or tags', 'Nada de git push.', 'No commits, git push or tags', 'Arregla el menú. Nada de hacer push a main',
  'Do not push, tag or release', "Don't push to main", 'Never push to main', 'Prohibido push, deploy y releases', 'No hagas push ni borres nada',
  'Without push or deploy', 'Nunca hagas push', 'Not push, tags or releases', 'No commits, push, tags nor releases'
];
const ORDERS = [
  'No cambies el diseño, publica la web', 'No toques el README, haz push a main', 'Haz push a main', 'no hagas commit, pero haz push',
  'Haz push sin tests', 'No commits. Haz push a main'
];

test('detectSensitivity: a negation covers its whole list, an order after it still counts', () => {
  for (const s of FORBIDDEN) assert.deepEqual(detectSensitivity(s), [], s);
  for (const s of ORDERS) assert.deepEqual(detectSensitivity(s), ['publish'], s);
});

test('askedByUser: the owner\'s own prohibition never grants a push, an order does', () => {
  for (const s of FORBIDDEN) assert.deepEqual(askedByUser(s), [], s);
  for (const s of ORDERS) assert.deepEqual(askedByUser(s), ['publish'], s);
  assert.deepEqual(askedByUser('haz push'), ['publish']);
});

test('ambiguous joins take the safe side of each use', () => {
  // «don't deploy or publish»: flagged for approval, but never granted.
  assert.deepEqual(detectSensitivity("Don't deploy or publish anything"), ['publish']);
  assert.deepEqual(askedByUser("Don't deploy or publish anything"), []);
  assert.deepEqual(detectSensitivity('No hagas commit y publica'), ['publish']);
  assert.deepEqual(askedByUser('No hagas commit y publica'), []);
  assert.deepEqual(detectSensitivity('Do not edit the docs, push to main'), ['publish']);
  assert.deepEqual(askedByUser('Do not edit the docs, push to main'), []);
});

test('negation does not hide other tags', () => {
  assert.deepEqual(detectSensitivity('No hagas push, borra la carpeta X'), ['destructive']);
  assert.deepEqual(detectSensitivity('No commits, push o tags, borra la carpeta dist'), ['destructive']);
  assert.deepEqual(detectSensitivity('Sin push. Borra la carpeta dist'), ['destructive']);
  assert.deepEqual(detectSensitivity('No cambies el diseño, envía un correo a los clientes'), ['external_write']);
  assert.deepEqual(detectSensitivity('Sin push, guarda el token en .env'), ['credential_access']);
});

test('deletionAskedByUser takes the safe side for a deletion that may be negated', () => {
  assert.equal(deletionAskedByUser('Borra a.txt', 'Borra a.txt'), true);
  assert.equal(deletionAskedByUser('No hagas push, borra a.txt', 'Borra a.txt'), true);
  assert.equal(deletionAskedByUser('No borres nada ni b.txt', 'Borra a.txt'), false);
  assert.equal(deletionAskedByUser("Don't touch it or delete a.txt", 'Borra a.txt'), false);
});

test('approvalGrantsPublish needs the explicit tag and a verified approval', () => {
  const tagged = { sensitivity: ['publish'], user_asked: ['publish_tagged'] };
  assert.equal(approvalGrantsPublish(tagged, true), true);
  assert.equal(approvalGrantsPublish(tagged, false), false);
  assert.equal(approvalGrantsPublish({ sensitivity: ['publish'], user_asked: [] }, true), false, 'old tasks and keyword-only tags grant nothing');
  assert.equal(approvalGrantsPublish({ sensitivity: ['financial'], user_asked: ['publish_tagged'] }, true), false);
});

test('board: a keyword-only publish tag asks but does not grant; an explicit one does once approved and signed', async () => {
  const t = tempHome();
  try {
    const { ctx } = await import('../src/platform/context.mjs');
    const { Board } = await import('../src/domain/tasks/board.mjs');
    const board = new Board();
    const dir = path.join(t.home, 'web', 'tienda'); fs.mkdirSync(dir, { recursive: true });
    board.addProject({ name: 'tienda', path: dir }, 'usuario');
    assert.equal(ctx.config.permissions.mode, 'auto');
    const make = (description, extra = {}, actor = 'claude') => board.createTask({ project: 'tienda', title: 'T', description, agent: 'claude', ...extra }, actor);
    const keyword = make('Haz git push a main');
    assert.ok(keyword.sensitivity.includes('publish')); assert.equal(keyword.status, 'awaiting_approval');
    const approvedKeyword = board.approve(keyword.id, 'approved', 'usuario');
    assert.equal(board.approvalOk(approvedKeyword), true);
    assert.equal(approvalGrantsPublish(approvedKeyword, board.approvalOk(approvedKeyword)), false, 'keyword tag: approval does not grant the push');
    const explicit = make('Publica la web', { sensitivity: ['publish'] });
    assert.equal(explicit.status, 'awaiting_approval');
    assert.equal(approvalGrantsPublish(explicit, board.approvalOk(explicit)), false, 'not approved yet');
    const approvedExplicit = board.approve(explicit.id, 'approved', 'usuario');
    assert.equal(approvalGrantsPublish(approvedExplicit, board.approvalOk(approvedExplicit)), true);
    // The marker is part of what the user signed: stripping it (or adding it) breaks the approval.
    const forged = { ...approvedKeyword, user_asked: ['publish_tagged'] };
    assert.equal(board.approvalOk(forged), false, 'adding the marker to a signed task invalidates the approval');
    const stripped = { ...approvedExplicit, user_asked: [] };
    assert.equal(board.approvalOk(stripped), false);
    // The owner's plain words still grant, with no approval at all.
    board.addChat('usuario', 'Termina la tienda y haz push');
    const asked = make('Haz git push a main', {}, 'orb');
    assert.equal(asked.status, 'queued'); assert.deepEqual(asked.user_asked, ['publish']);
    // «No push» in the owner's words does not.
    board.addChat('orb', 'ok'); board.addChat('orb', 'ok2');
    board.addChat('usuario', 'Arregla el menú. Nada de hacer push a main');
    const denied = make('Haz git push a main', {}, 'orb');
    assert.equal(denied.status, 'awaiting_approval'); assert.deepEqual(denied.user_asked, []);
    board.db.close();
  } finally { t.cleanup(); }
});
