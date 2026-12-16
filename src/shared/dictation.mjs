// Speech-to-text engines the dictation button can use, and which one is really used. Shared by the engine (detection)
// and the window (the choice), so the rule «a missing engine falls back to Windows» lives in one place.
export const DICTATION_ENGINES = Object.freeze(['windows', 'handy', 'whisper']);

export const dictationChoice = (config) => (DICTATION_ENGINES.includes(config?.ui?.dictation) ? config.ui.dictation : 'windows');

// found: { handy: boolean, whisper: boolean } as src/engine/host/dictation.mjs › detectEngines reports.
// reason: why Windows is used instead of the chosen engine ('missing'), null when the choice stands.
export function resolveDictation(choice, found = {}) {
  const wanted = DICTATION_ENGINES.includes(choice) ? choice : 'windows';
  if (wanted === 'windows') return { engine: 'windows', wanted, fellBack: false, reason: null };
  if (!found?.[wanted]) return { engine: 'windows', wanted, fellBack: true, reason: 'missing' };
  return { engine: wanted, wanted, fellBack: false, reason: null };
}

// What pressing the microphone does with Handy. Pure, so the rules (toggle, Esc cancels, nothing is ever sent) are tested
// without a window. phase: null | 'listening'. The text Handy produces is pasted into the draft by Handy itself; Orb never
// sends it, hence `send: false` is part of every plan.
export function handyPress(phase) {
  return phase === 'listening' ? { call: 'toggle', next: null, send: false } : { call: 'toggle', next: 'listening', send: false };
}
// Esc while Handy records throws the recording away; any other key, or Esc when nothing records, does nothing.
export function handyKey(phase, key) {
  return phase === 'listening' && key === 'Escape' ? { call: 'cancel', next: null, send: false } : null;
}
// Handy is installed but Windows is still the engine: offer (never apply) the switch.
export const suggestHandy = (choice, found = {}) => dictationChoiceValue(choice) === 'windows' && Boolean(found?.handy?.found);
const dictationChoiceValue = (choice) => (DICTATION_ENGINES.includes(choice) ? choice : 'windows');
// Handy may be stopped from its own shortcut, which Orb cannot see: the «recording» state lapses after this long.
export const HANDY_LISTEN_LIMIT_MS = 120_000;

// Handy can be set to press Enter after pasting. While it may still be pasting (recording, and a while after it stops, for
// the transcription) an Enter that comes right after the text changed is swallowed, so dictated text never sends itself.
export const HANDY_ENTER_GUARD_MS = 1500;
export const HANDY_PASTE_WAIT_MS = 20_000;
export const handyEnterBlocked = ({ armedUntil = 0, lastChange = 0, now = Date.now() } = {}) => now < armedUntil && now - lastChange < HANDY_ENTER_GUARD_MS;
// Only a paste-like change arms the Enter guard: a single keystroke (or a short edit) never does, so typing a word and
// pressing Enter still sends.
export const handyPasteLike = (prevLength, nextLength, inputType = '') => inputType === 'insertFromPaste' || nextLength - prevLength > 3;
