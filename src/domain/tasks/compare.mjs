// «Compare agents»: one request sent to 2-3 agents or models, each in its own isolated copy. Pure helpers of the feature.

export const COMPARE_MIN = 2;
export const COMPARE_MAX = 3;

// Settings keys: the group (compare:<id>), the group an attempt belongs to, and the group a judge task belongs to.
export const groupKey = (id) => `compare:${id}`;
export const attemptKey = (taskId) => `compareOf:${taskId}`;
export const judgeKey = (taskId) => `compareJudge:${taskId}`;

// The attempt the judge recommends: «GANADOR: #12» / «WINNER: #12», in any case, with markdown around it, the id with or
// without «#». Only an id of the group counts, so a task number quoted in the reasons can never be taken as the winner.
// → the task id, or null.
export function winnerOf(text, ids) {
  const allowed = new Set((ids ?? []).map(Number));
  const plain = String(text ?? '').replace(/[*_`~>]+/g, ' ');
  for (const m of plain.matchAll(/\b(?:GANADOR|WINNER)\b\s*[:=\-–—]?\s*(?:la\s+tarea|el\s+intento|task|attempt)?\s*#?\s*(\d{1,12})\b/gi)) {
    const id = Number(m[1]);
    if (allowed.has(id)) return id;
  }
  return null;
}

// The attempts as the user sent them: 2-3, an agent from the list each and no agent+model pair twice.
// → { attempts } with the normal form, or { error } with a message key and its values.
export function checkAttempts(raw, agents) {
  if (!Array.isArray(raw) || raw.length < COMPARE_MIN || raw.length > COMPARE_MAX) return { error: ['msg.compare.count', { min: COMPARE_MIN, max: COMPARE_MAX }] };
  const seen = new Set(); const attempts = [];
  for (const a of raw) {
    const agent = String(a?.agent ?? '');
    if (!agents.includes(agent)) return { error: ['msg.compare.agent', { agent: agent || '?', list: agents.join(', ') }] };
    const model = a.model ? String(a.model).slice(0, 80) : null;
    const key = `${agent}|${model ?? ''}`;
    if (seen.has(key)) return { error: ['msg.compare.duplicate', { agent, model: model ?? '-' }] };
    seen.add(key);
    attempts.push({ agent, model, reasoning: ['low', 'medium', 'high'].includes(a.reasoning) ? a.reasoning : 'medium' });
  }
  return { attempts };
}
