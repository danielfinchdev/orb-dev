// How the model selector orders and offers the models of one agent. Pure (no DOM): the lists the window draws and the
// tests read come from here.
import { USUAL_LEVELS, knownLevels, nearestLevel } from './reasoning-levels.mjs';

export const TOP_MODELS = 3;

// The model of `models` that an id from the usage history stands for: the same id, the same id in other case, or the
// alias («opus») of a full id («claude-opus-5-5»). null when the agent no longer lists it.
export function findModel(models, id) {
  if (id == null) return null;
  const low = String(id).toLowerCase();
  const named = models.filter((m) => m.id != null);
  return named.find((m) => m.id === id) ?? named.find((m) => String(m.id).toLowerCase() === low)
    ?? (/^(sonnet|opus|haiku)$/.test(low) ? named.find((m) => m.id && String(m.id).toLowerCase().includes(low)) : null) ?? null;
}

// The models on top of an agent and the rest behind «Ver más modelos». The top ones are the agent's most used over the
// last 30 days (`used`, most first, as the catalog says); what is missing up to `limit` is filled with the recommended
// models and then with the main ones, so an agent with no history still opens on something sensible. A model that is out
// of usage is never filled in. The model in use is always on top, even when it is an old one.
export function splitModels(models, used = [], { limit = TOP_MODELS, current = null } = {}) {
  const top = [];
  const add = (m) => { if (m && !top.includes(m) && top.length < limit) top.push(m); };
  for (const id of used ?? []) add(findModel(models, id));
  for (const m of models) if (m.recommended && !m.limitedUntil) add(m);
  for (const m of models) if (m.main !== false && !m.limitedUntil) add(m);
  const now = current == null ? null : findModel(models, current);
  if (now && !top.includes(now)) top.push(now);
  return { top, rest: models.filter((m) => !top.includes(m)) };
}

// The reasoning levels a model takes, as its agent reported them. Without a list, the usual three, except Cursor, which
// sets the effort through the model variant and so offers none.
export const levelsOfModel = (agentId, model) => (model?.efforts?.length ? knownLevels(model.efforts) : agentId === 'cursor' ? [] : USUAL_LEVELS);

// What choosing a model with `current` reasoning in mind sends: the level it keeps (the closest the model takes) and
// whether the model asks for a submenu (more than one level to choose from).
export function reasoningFor(levels, current) {
  return { ask: levels.length > 1, level: levels.length ? nearestLevel(current ?? 'medium', levels) : null };
}
