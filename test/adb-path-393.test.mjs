// Under «total» the agent's PATH starts with Orb's own adb folder, under the variable's own spelling.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathWith } from '../src/platform/proc.mjs';

test('pathWith puts the folder first and keeps the existing spelling of the variable', () => {
  const dir = path.join('C:', 'Orb', 'core', 'herramientas', 'adb');
  const win = pathWith(dir, { Path: 'C:\\Windows' });
  assert.deepEqual(Object.keys(win), ['Path']);
  assert.equal(win.Path, `${dir}${path.delimiter}C:\\Windows`);
  assert.equal(pathWith(dir, { PATH: '/usr/bin' }).PATH, `${dir}${path.delimiter}/usr/bin`);
  assert.equal(Object.values(pathWith(dir, {}))[0], dir, 'no PATH at all');
});
