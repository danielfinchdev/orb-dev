// A card one of Orb's fixed limits asked (publishing: body.once) asks again every time, so no screen offers «always» on
// it: the PC and phone web card of a chat, the assistant's chat, and the Android app's two cards. The engine already
// answers «always» there as «allow» (live.mjs › Approvals); these pins keep the buttons from promising more.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers.mjs';

const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const CHATS = ['android', 'app', 'src', 'main', 'java', 'dev', 'orb', 'app', 'ui', 'chats'];

test('the chat card and the assistant chat card hide «always» on a once card', () => {
  assert.match(read('src', 'ui', 'views', 'session.jsx'), /\{body\.once \? null : <Button [^>]*onClick=\{\(\) => answer\('always'\)\} data-testid="approve-always">/);
  assert.match(read('src', 'ui', 'views', 'chat.jsx'), /\{m\.meta\.once \? null : <Button [^>]*onClick=\{\(\) => answer\('always'\)\} data-testid="chat-approve-always">/);
});

test('the Android cards read once and hide «always» and its scope line', () => {
  assert.match(read(...CHATS, 'DirectChatModel.kt'), /once = o\.bool\("once"\)/);
  assert.match(read(...CHATS, 'OrbeChatModel.kt'), /once = meta\.bool\("once"\)/);
  const items = read(...CHATS, 'DirectChatItems.kt');
  assert.match(items, /if \(!a\.once\) Text\(DirectTexts\.PERMIT_ALWAYS_SCOPE/);
  assert.match(items, /if \(!a\.once\) OrbButton\(\s*DirectTexts\.PERMIT_ALWAYS_SHORT, \{ onDecide\("always"\) \}/);
  assert.match(read(...CHATS, 'ChatBubbles.kt'), /if \(!p\.once\) OrbButton\(ChatTexts\.PERMIT_ALWAYS, \{ actions\.decideRequest\(m, "always"\) \}/);
});
