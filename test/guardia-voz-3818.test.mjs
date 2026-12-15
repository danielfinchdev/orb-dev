// The greeting voice kit is a program Orb runs: no agent may write into its folders, whatever the mode.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { defaultPersonalRoots, setPersonalRoots, isOrbData } from '../src/domain/security/guard.mjs';
// Orb's guard reads Windows paths; Linux is not supported yet.
const WIN_ONLY = { skip: process.platform !== 'win32' && "Orb's guard reads Windows paths; Linux is not supported yet" };

after(() => setPersonalRoots(defaultPersonalRoots()));

test('the default folder of the voice kit and ORB_VOICE_DIR are closed to agents', WIN_ONLY, () => {
  const env = { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local', APPDATA: 'C:\\Users\\a\\AppData\\Roaming', ORB_VOICE_DIR: 'D:\\voz\\kit' };
  const roots = defaultPersonalRoots(env, 'C:\\Users\\a');
  assert.ok(roots.includes(path.join('C:\\Users\\a\\AppData\\Local', 'orb-voz')));
  assert.ok(roots.includes('D:\\voz\\kit'));
  setPersonalRoots(roots);
  const internal = 'C:\\core';
  for (const target of ['C:\\Users\\a\\AppData\\Local\\orb-voz\\bin\\sherpa-onnx-offline-tts.exe', 'C:\\Users\\a\\AppData\\Local\\orb-voz\\bin\\version.dll', 'D:\\voz\\kit\\voice\\model.onnx']) {
    assert.equal(isOrbData(target, internal, 'C:\\work'), true, target);
  }
  assert.equal(isOrbData('C:\\work\\project\\a.txt', internal, 'C:\\work'), false, 'projects stay open');
  assert.equal(isOrbData('C:\\Users\\a\\AppData\\Local\\orb-voz-other\\x', internal, 'C:\\work'), false, 'only the kit itself');
  assert.deepEqual(defaultPersonalRoots({ LOCALAPPDATA: 'C:\\L' }, 'C:\\Users\\a').filter((r) => /orb-voz/.test(r)), [path.join('C:\\L', 'orb-voz')], 'without ORB_VOICE_DIR only the default');
});
