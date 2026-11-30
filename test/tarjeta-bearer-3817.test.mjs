// A card never hides a command behind the word Bearer: the token is on the same line and holds no slash.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactSecretsForCard } from '../src/shared/secrets-scan.mjs';

test('3.8.17 card: the line after Bearer, and a path after it, stay visible', () => {
  for (const t of ['echo Bearer\nscripts/evil.sh', 'echo Bearer\r\nevilprogram1', 'echo Bearer scripts/evil.sh', 'echo Bearer evilname1/run']) assert.equal(redactSecretsForCard(t, 'en'), t);
  assert.equal(redactSecretsForCard('-H "Authorization: Bearer abc.def-ghi_jkl123"', 'en'), '-H "Authorization: Bearer abc.def-ghi_jkl123"'.replace('Bearer abc.def-ghi_jkl123', '[secret hidden]'));
});
