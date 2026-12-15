// 3.8.18: a page an agent showed in a chat comes back after Orb is locked and unlocked with the master password, even
// when the secrets stayed open under the lock screen (only the screen went up and down). Engine and fake agent only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tempHome, startEngine, until, fake } from './helpers.mjs';
import { TEST_MASTER } from './fixtures/e2e-flows.mjs';

test('a chat\'s page is gone while Orb is locked and back, once, after the master password', async () => {
  const t = tempHome();
  const e = await startEngine(t.home, { env: { ORB_FAKE_AGENTS: fake('fake-live.mjs') } });
  const script = path.join(os.tmpdir(), `orb-pagina-${process.pid}.json`);
  try {
    await e.call('master.create', { password: TEST_MASTER });
    const chat = await e.call('sessions.create', { agent: 'claude', title: 'Página' });
    fs.writeFileSync(script, JSON.stringify([['orb_html_show', { title: 'T', html: '<p>hola</p>' }]]));
    await e.call('sessions.send', { id: chat.id, text: `NAVEGA_GUION ${script}` });
    await until(async () => (await e.call('htmlPages.list')).length === 1, 'the page is shown', 30000);
    const [shown] = await e.call('htmlPages.list');
    await e.call('master.lock', { reason: 'hand' });
    assert.deepEqual(await e.call('htmlPages.list').catch(() => []), [], 'nothing in memory while locked');
    await e.call('master.unlock', { password: TEST_MASTER });
    await until(async () => (await e.call('htmlPages.list')).length === 1, 'the page comes back', 10000);
    await new Promise((r) => setTimeout(r, 500));
    const back = await e.call('htmlPages.list');
    assert.deepEqual(back.map((p) => [p.id, p.internet]), [[shown.id, false]], 'the same page, once, with internet off');
  } finally {
    fs.rmSync(script, { force: true });
    await e.stop();
    t.cleanup();
  }
});
