// «Añadir al chat»: text that another part of the window wants in the message box (a file found with Ctrl+P, a line found
// with Ctrl+Shift+F, a text selected in a message). The chat on screen takes it; with no chat open, a new one opens and
// takes it when it appears. Nothing is sent: the person reads it and sends it.
import { useEffect, useRef } from 'react';
import { getState, go } from './store.js';
import { appendToBox, asQuote, asPath } from '../../shared/chat-compose.mjs';
import { keyOfRoute } from '../../shared/tabs.mjs';

const handlers = []; // { key, handle } of the chat views on screen
const waiting = [];

export { appendToBox, asQuote, asPath };

export function addToChat(text) {
  const t = String(text ?? '');
  if (!t.trim()) return;
  const take = pickHandler(handlers, keyOfRoute(getState().route));
  if (take) { take.handle(t); return; }
  waiting.push(t);
  const { route } = getState();
  if (route?.view !== 'chat') go({ view: 'chat' });
}

// With the split view several chats are mounted at once: the store's route is the focused pane, so the view whose `key`
// is that route's tab key takes the text. Without a match (or without keys) the last one to appear does.
export function pickHandler(list, routeKey) {
  return (routeKey && list.find((h) => h.key === routeKey)) || list.at(-1);
}

// The chat view's side: `put(text)` writes into its box; `key` is its tab key (T.keyOfRoute of its own route).
export function useAddToChat(put, key = null) {
  const ref = useRef(put); ref.current = put;
  useEffect(() => {
    const handle = (text) => ref.current(text);
    const entry = { key, handle };
    handlers.push(entry);
    while (waiting.length) handle(waiting.shift());
    return () => { const i = handlers.indexOf(entry); if (i >= 0) handlers.splice(i, 1); };
  }, [key]);
}
