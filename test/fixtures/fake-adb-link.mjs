// A fake adb for «connect by address»: FAKE_ADB_DIR/state holds the state `adb devices -l` shows for the address
// ("unauthorized" or "device"; absent = not listed). `connect` answers FAKE_ADB_CONNECT or "connected to <address>".
import fs from 'node:fs';
import path from 'node:path';
const a = process.argv.slice(2);
const dir = process.env.FAKE_ADB_DIR ?? '.';
if (process.env.FAKE_ADB_LOG) fs.appendFileSync(process.env.FAKE_ADB_LOG, `${JSON.stringify(a)}\n`);
const read = (n) => { try { return fs.readFileSync(path.join(dir, n), 'utf8').trim(); } catch { return ''; } };
if (a[0] === 'devices') {
  const st = read('state');
  process.stdout.write(`List of devices attached\n${st ? `100.67.131.107:5555\t${st} product:shiba model:SM_S911B device:shiba transport_id:1\n` : ''}\n`);
} else if (a[0] === 'connect') process.stdout.write(process.env.FAKE_ADB_CONNECT || `connected to ${a[1]}\n`);
else if (a[0] === 'mdns') process.stdout.write(`List of discovered mdns services\n${read('mdns.txt')}\n`);
else process.exit(1);
