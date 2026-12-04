// What Orb knows about a model, from what its agent declares about it (the description and the model that replaces it,
// for Codex; the family and version, for Claude) and never from a code name alone: which kind it is (light, balanced,
// heavy), whether it is a main model or an older one, and how to search and type models in the selector. Pure, so the
// engine (what Orb picks) and the windows (what the selector shows) say the same.

export const MAIN_MAX = 8; // main models shown per agent without «Más modelos»
export const HEAVY_FAMILY = /opus|fable|(^|[-_.])pro($|[-_.])|ultra|max\b|xhigh|o3\b|o1\b/i;
const LIGHT_NAME = /haiku|mini\b|nano|flash|lite\b|small|spark/i;
const CLAUDE_FAMILIES = ['opus', 'sonnet', 'haiku', 'fable'];

// The wording agents use for their own models. Anything not matching stays «balanced» and main.
const SAYS_LIGHT = /\b(affordable|cheap(?:est)?|lightweight|light-weight|low[- ]cost|lowest cost|smallest|tiny|economical)\b/i;
const SAYS_HEAVY = /\b(most (?:capable|powerful|advanced|intelligent)|flagship|highest[- ]quality|frontier)\b/i;
const SAYS_OLDER = /\b(previous generation|legacy|older|deprecated|superseded|outdated)\b/i;

export const declaredTier = (description) => {
  const d = String(description ?? '');
  return SAYS_HEAVY.test(d) ? 'heavy' : SAYS_LIGHT.test(d) ? 'light' : null;
};

// «5.5» → 5005, «4-6» → 4006, a date after the version is not a minor number.
export function versionOf(m) {
  const x = String(m?.label ?? m?.id ?? '').match(/(\d+)(?:[.\-_](\d{1,2})(?!\d))?/) ?? String(m?.id ?? '').match(/(\d+)(?:[.\-_](\d{1,2})(?!\d))?/);
  return x ? Number(x[1]) * 1000 + Number(x[2] ?? 0) : 0;
}
export const familyOf = (m) => CLAUDE_FAMILIES.find((f) => `${m?.id ?? ''} ${m?.label ?? ''}`.toLowerCase().includes(f)) ?? null;

// list: [{ id, label, description?, upgrade?, default? }]. Returns each one with its tier and main (true: shown without
// «Más modelos»). heavyModels: the ones the settings call heavy. An older model without words of its own takes the kind
// of the model that replaces it.
export function classifyModels(agent, list, { heavyModels = [] } = {}) {
  const byId = new Map(list.map((m) => [m.id, m]));
  const tierOf = (m, hops = 0) => {
    if (heavyModels.some((h) => m.id === h || m.id.includes(h))) return 'heavy';
    const said = declaredTier(m.description);
    if (said) return said;
    if (HEAVY_FAMILY.test(m.id)) return 'heavy';
    if (LIGHT_NAME.test(`${m.id} ${m.label ?? ''}`)) return 'light';
    const up = m.upgrade && hops < 5 ? byId.get(m.upgrade) : null;
    return up ? tierOf(up, hops + 1) : 'balanced';
  };
  const newest = {};
  if (agent === 'claude') for (const m of list) { const f = familyOf(m); if (f) newest[f] = Math.max(newest[f] ?? 0, versionOf(m)); }
  const olderOf = (m) => {
    if (agent === 'claude') { const f = familyOf(m); return Boolean(f) && versionOf(m) < newest[f]; }
    return Boolean(m.upgrade) || SAYS_OLDER.test(String(m.description ?? ''));
  };
  const rows = list.map((m) => { const older = olderOf(m); return { ...m, tier: tierOf(m), older, main: !older }; });
  if (agent === 'claude') return rows;
  // the agent's default first, and no more than MAIN_MAX main ones (an agent that declares nothing lists them all).
  let n = 0;
  const first = [...rows].sort((a, b) => Number(Boolean(b.default)) - Number(Boolean(a.default)));
  const keep = new Set(first.filter((m) => m.main && n++ < MAIN_MAX).map((m) => m.id));
  return rows.map((m) => ({ ...m, main: keep.has(m.id) }));
}

// bajo / medio / alto: how fast a model uses the plan, from its kind.
export const consumptionOf = (tier) => (tier === 'light' ? 'low' : tier === 'heavy' ? 'high' : 'mid');

const plain = (s) => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
// the models whose name, id, description or keywords (what the caller adds: the agent's name, Orb's own line about the
// model) contain every word typed, in any case and with or without accents.
export function filterModels(list, text) {
  const words = plain(text).split(/\s+/).filter(Boolean);
  if (!words.length) return list;
  return list.filter((m) => { const hay = plain(`${m.id} ${m.label ?? ''} ${m.description ?? ''} ${m.keywords ?? ''}`); return words.every((w) => hay.includes(w)); });
}

// the same rule the engine applies to a model name it stores (catalog.rememberModels).
export const MODEL_ID = /^[A-Za-z0-9][\w.:\-/[\]=,@]{0,79}$/;
// What «Usar "texto"» would send: the trimmed text when it is a valid model name, otherwise null.
export const typedModel = (text) => { const v = String(text ?? '').trim(); return MODEL_ID.test(v) ? v : null; };

// How the selector describes a model in Spanish/English, as a locale key (the text is ours, short): by family for
// Claude, by the name the agent gave for Codex's lines; null when we know nothing (the caller falls back to the agent's
// own description and then to the kind).
export function describeKey(agent, m, older) {
  const text = `${m?.id ?? ''} ${m?.label ?? ''}`.toLowerCase();
  const line = agent === 'claude' ? familyOf(m)
    : agent === 'codex' ? ['astra', 'sol', 'terra', 'luna'].find((n) => new RegExp(`\\b${n}\\b`).test(text)) ?? (/\bmini\b/.test(text) ? 'mini' : /codex/.test(text) ? 'codex' : null)
      : null;
  return line ? `model.d.${older ? 'old.' : ''}${line}` : null;
}
