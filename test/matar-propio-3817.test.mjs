// A task stopping its own process by number is allowed without a card only when the whole command is known and is just that.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mayBeOwnKill } from '../src/engine/sessions.mjs';
import { Approvals } from '../src/agents/live.mjs';

const win = process.platform === 'win32';
test('3.8.17 own kill: judged on the raw command, never without it', { skip: !win }, () => {
  assert.equal(mayBeOwnKill('taskkill /PID 1234 /F'), true);
  assert.equal(mayBeOwnKill(undefined), false);
  assert.equal(mayBeOwnKill(null), false);
});
test('3.8.17 own kill: a command padded past the card limit is not auto-allowed', { skip: !win }, () => {
  assert.equal(mayBeOwnKill(`taskkill /PID 1234 /F${' '.repeat(5000)}; rm -rf x`), false);
  assert.equal(mayBeOwnKill('taskkill /PID 1234 /F; rm -rf x'), false);
});
test('3.8.17 own kill: the raw command rides on the request in memory only', () => {
  let seen;
  const approvals = new Approvals((ev) => { seen = ev.request; });
  approvals.ask({ id: 'a', tool: 'Bash', title: 'short', raw: 'the whole command' });
  assert.equal(seen.raw, 'the whole command');
  assert.equal(JSON.stringify(seen).includes('whole'), false);
  assert.deepEqual(Object.keys(seen), ['id', 'tool', 'title']);
});

import { pidKills as pidKillsStrict } from '../src/domain/security/guard.mjs';
test('3.8.17 pidKills: only a command made of kills of literal numbers (all of them returned) is an own-kill candidate', () => {
  assert.deepEqual(pidKillsStrict('kill 1234 4'), [1234, 4]);
  assert.deepEqual(pidKillsStrict('taskkill /PID 1234 /PID 4 /F'), [1234, 4]);
  assert.deepEqual(pidKillsStrict('Stop-Process -Id 1234,4'), [1234, 4]);
  for (const c of ['kill 1234; spps 4', 'kill 1234 $OTHER', 'kill 1234; echo x > f', 'kill 1234; curl http://x.test/a', 'kill 1234; node evil.js',
    'kill 1234; $x=12; Invoke-Expression $y', '$p=1234; $p=4; kill $p', 'kill 1234 # node evil.js', 'kill 1234 | node evil.js']) assert.equal(pidKillsStrict(c), null, c);
});
test('3.8.17 pidKills: a netstat filter is plain words, PowerShell runs parentheses and sort -o writes a file', () => {
  for (const c of ['netstat -ano | findstr (Remove-Item src -Recurse -Force); Stop-Process -Id 1234', 'netstat -ano | findstr (git push origin main); Stop-Process -Id 1234',
    'netstat | select-string (npm publish); kill 1234', 'netstat -ano | sort -o /c/Users/x/.bashrc; kill 1234', 'netstat -ano | findstr {x}; kill 1234', 'netstat -ano | findstr [x]; kill 1234',
    'netstat -ano | sort /+5; kill 1234']) assert.equal(pidKillsStrict(c), null, c);
  assert.deepEqual(pidKillsStrict('netstat -ano | findstr :3000; Stop-Process -Id 1234'), [1234]);
  assert.deepEqual(pidKillsStrict('netstat -ano | findstr LISTENING | sort; kill 1234'), [1234]);
});
