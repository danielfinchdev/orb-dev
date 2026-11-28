// «Iniciar test»: a new conversation that asks the assistant for a demo web page built with several models. It spends the
// subscription's usage, so it asks first, and it changes none of the user's settings. Kept apart from the store so it
// can be tested without a window.

// confirm: resolves true when the person accepts; nothing at all happens otherwise. onStart: runs once accepted.
// → the chat.send result, or null when cancelled.
export async function healthTest({ confirm, onStart, call, t, prompt, projects = [], agent, day = new Date().toLocaleDateString('sv').replace(/-/g, '') }) {
  if (!(await confirm())) return null;
  onStart?.();
  // a project of its own (never one of the user's), so the assistant has nothing to ask about.
  const taken = new Set(projects.map((p) => String(p.name).toLowerCase()));
  let name = `prueba-orb-${day}`; for (let i = 2; taken.has(name.toLowerCase()); i++) name = `prueba-orb-${day}-${i}`;
  const project = await call('projects.create', { name, category: 'web', notes: t('test.projectNotes') });
  // Cursor cannot coordinate the agents: this one conversation runs with Claude, and the chosen assistant stays as it is.
  const brain = agent === 'cursor' ? { brain: { agent: 'claude', model: '' }, once: true } : {};
  return call('chat.send', { text: t('test.wrap', { prompt, project: project.name }), project: project.name, ...brain });
}
