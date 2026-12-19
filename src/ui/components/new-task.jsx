import { notifyOk } from '@/lib/notify.js';
import { form } from '@/components/dialogs.jsx';
import { ProjectIcon } from '@/components/project-icon.jsx';
import { Field, Input, Textarea } from '@/components/ui/basic.jsx';
import { Select, Switch, Checkbox } from '@/components/ui/overlay.jsx';
import { Note } from '@/components/ui/primitives.jsx';
import { Button } from '@/components/ui/button.jsx';
import { AccountTag, modelsOf } from '@/components/brain-picker.jsx';
import { call, getState, go, fullPc } from '@/lib/store.js';

const AUTO_MODEL = '__auto';
const MAX_ATTEMPTS = 3;

// «Probar con varios agentes»: 2-3 rows of agent and model (the engine refuses a repeated pair and says why, shown under the fields).
function CompareRows({ tr, v, set, agents, catalog }) {
  const rows = v.attempts;
  const patch = (i, change) => set({ attempts: rows.map((r, k) => (k === i ? { ...r, ...change } : r)) });
  const modelOptions = (agent) => [{ value: AUTO_MODEL, label: tr('tasks.compare.modelAuto') }, ...modelsOf(catalog.find((a) => a.id === agent)).filter((m) => m.id).map((m) => ({ value: m.id, label: m.label }))];
  const times = rows.length + (v.judge ? 1 : 0);
  return (
    <div className="grid gap-3" data-testid="compare-rows">
      {rows.map((r, i) => (
        <div key={i} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end" role="group" aria-label={tr('tasks.compare.attemptN', { n: i + 1 })}>
          <Field label={tr('tasks.compare.agentN', { n: i + 1 })}><Select className="w-full" value={r.agent} onValueChange={(agent) => patch(i, { agent, model: AUTO_MODEL })} options={agents.map((a) => ({ value: a.id, label: a.label }))} data-testid={`compare-agent-${i}`} /></Field>
          <Field label={tr('tasks.compare.modelN', { n: i + 1 })}><Select className="w-full" value={r.model} onValueChange={(model) => patch(i, { model })} options={modelOptions(r.agent)} data-testid={`compare-model-${i}`} /></Field>
          {rows.length > 2 ? <Button type="button" variant="ghost" size="sm" onClick={() => set({ attempts: rows.filter((_, k) => k !== i) })} aria-label={tr('tasks.compare.remove', { n: i + 1 })}>{tr('tasks.compare.remove', { n: i + 1 })}</Button> : null}
        </div>
      ))}
      {rows.length < MAX_ATTEMPTS ? <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => set({ attempts: [...rows, { agent: agents[rows.length % agents.length].id, model: AUTO_MODEL }] })} data-testid="compare-add">{tr('tasks.compare.add')}</Button> : null}
      <label className="flex items-start gap-2 text-control">
        <Checkbox checked={v.judge} onCheckedChange={(on) => set({ judge: on === true })} data-testid="compare-judge" />
        <span className="grid gap-0.5"><span className="font-medium">{tr('tasks.compare.judge')}</span><span className="text-muted-foreground text-xs">{tr('tasks.compare.judgeHint')}</span></span>
      </label>
      <Note tone="warning" data-testid="compare-cost">{tr('tasks.compare.cost', { n: times })}{v.judge ? tr('tasks.compare.costJudge') : ''}</Note>
    </div>
  );
}

const reviewers = async () => (await call('agents.status')).filter((a) => a.enabled && a.installed);

// «Nueva tarea» (Tareas, and «Encargar una tarea» in a chat's Ficha): the same call Orbe makes when it creates a task
// (tasks.create); the guard then decides about approval. origin: the chat it is made from, kept only as a label.
// prefill: { title, description } to start from (a GitHub issue or the comments of a PR).
export async function askNewTask(tr, projects, current, origin = null, prefill = null) {
  const agents = await reviewers();
  const catalog = await call('models.catalog').catch(() => []);
  const accountsOf = (agent) => agents.find((a) => a.id === agent)?.accounts ?? [];
  // a task made from a chat whose account is fixed, for that chat's agent, keeps that account (the engine enforces it too)
  const from = origin != null ? getState().sessions?.find((x) => String(x.id) === String(origin)) : null;
  const inherited = (agent) => (from?.account_fixed && from.account && from.agent === agent ? from.account : null);
  return form(tr('tasks.new.title'), {
    description: tr('tasks.new.desc'), wide: true,
    initial: { project: current ?? projects[0] ?? '', title: prefill?.title ?? '', description: prefill?.description ?? '', agent: 'any', account: 'auto', compare: false, judge: true, attempts: agents.slice(0, 2).map((a) => ({ agent: a.id, model: AUTO_MODEL })) },
    body: (v, set) => (<>
      <Field label={tr('tasks.new.project')}><Select className="w-full" value={v.project} onValueChange={(project) => set({ project })} options={projects.map((name) => ({ value: name, label: name, icon: <ProjectIcon name={name} small /> }))} /></Field>
      <Field label={tr('tasks.titleField')}><Input value={v.title} onChange={(e) => set({ title: e.target.value })} /></Field>
      <Field label={tr('tasks.new.description')}><Textarea rows={5} value={v.description} onChange={(e) => set({ description: e.target.value })} /></Field>
      {agents.length >= 2 && fullPc() ? <div className="grid gap-1">
        <label className="flex items-center gap-2 text-control font-medium"><Switch checked={v.compare} onCheckedChange={(on) => set({ compare: on === true })} data-testid="compare-switch" />{tr('tasks.compare.switch')}</label>
        <p className="text-muted-foreground text-xs">{tr('tasks.compare.switchHint')}</p>
      </div> : null}
      {v.compare ? <CompareRows tr={tr} v={v} set={set} agents={agents} catalog={catalog} /> : <>
      <Field label={tr('tasks.agent')}><Select className="w-full" value={v.agent} onValueChange={(agent) => set({ agent, account: 'auto' })} options={[{ value: 'any', label: tr('tasks.reassign.any') }, ...agents.map((a) => ({ value: a.id, label: a.label }))]} /></Field>
      {accountsOf(v.agent).length > 1 ? <Field label={tr('acct.account')} hint={inherited(v.agent) ? tr('acct.inherited') : tr('acct.taskHint')}><Select className="w-full" disabled={Boolean(inherited(v.agent))} value={inherited(v.agent) ?? v.account} onValueChange={(account) => set({ account })} options={[{ value: 'auto', label: tr('acct.auto') }, ...accountsOf(v.agent).filter((a) => a.enabled !== false).map((a) => ({ value: a.id, label: a.label, icon: <AccountTag acc={a} /> }))]} data-testid="task-account" /></Field> : null}
      </>}
    </>),
    ok: tr('tasks.new.ok'),
    onOk: async (v) => {
      if (v.compare) {
        const group = await call('tasks.compare', { project: v.project, title: v.title.trim(), description: v.description.trim(), judge: v.judge, attempts: v.attempts.map((r) => ({ agent: r.agent, ...(r.model !== AUTO_MODEL ? { model: r.model } : {}) })), ...(prefill ? { prefill: true } : {}) });
        notifyOk(tr('tasks.compare.started'));
        go({ view: 'tasks', compare: group.id });
        return { compare: group.id };
      }
      const made = await call('tasks.create', { project: v.project, title: v.title.trim(), description: v.description.trim(), agent: v.agent, ...(inherited(v.agent) || v.account !== 'auto' ? { account: inherited(v.agent) ?? v.account } : {}), ...(origin != null ? { origin_session: origin } : {}), ...(prefill ? { prefill: true } : {}) }); notifyOk(tr('tasks.new.done')); return made; }
  });
}
