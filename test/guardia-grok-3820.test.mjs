// Grok Build's login and settings (~/.grok) are the owner's credentials: closed to agents in every mode, like Cursor's.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { defaultPersonalRoots, setPersonalRoots, isOrbData } from '../src/domain/security/guard.mjs';
const WIN_ONLY = { skip: process.platform !== 'win32' && "Orb's guard reads Windows paths; Linux is not supported yet" };

after(() => setPersonalRoots(defaultPersonalRoots()));

test('the login and settings of Grok Build are closed to agents, for reading too', WIN_ONLY, () => {
  setPersonalRoots(defaultPersonalRoots({ LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local', APPDATA: 'C:\\Users\\a\\AppData\\Roaming' }, 'C:\\Users\\a'));
  const internal = 'C:\\core';
  for (const target of ['C:\\Users\\a\\.grok\\auth.json', 'C:\\Users\\a\\.grok\\config.toml', '~/.grok/auth.json'.replace('~', 'C:\\Users\\a')]) {
    assert.equal(isOrbData(target, internal, 'C:\\work'), true, target);
    assert.equal(isOrbData(target, internal, 'C:\\work', { read: true }), true, `${target} (read)`);
  }
  assert.equal(isOrbData('C:\\Users\\a\\.grok\\sessions\\x.jsonl', internal, 'C:\\work', { read: true }), true, 'its sessions too');
  assert.equal(isOrbData('C:\\Users\\a\\.grokker\\x', internal, 'C:\\work'), false, 'only that folder');
});
