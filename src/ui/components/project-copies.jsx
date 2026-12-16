// «Copias» of the project page: what each separate copy (of a chat or a task) gets when it is made: files git does not keep,
// setup commands and the web preview command. The commands go through the guard (src/engine/copy-ready.mjs); the ones it
// asks about wait here for the owner's approval.
import { useEffect, useState } from 'react';
import { CopyPlus } from 'lucide-react';
import { Badge, Field, Textarea, Input } from '@/components/ui/basic.jsx';
import { Button } from '@/components/ui/button.jsx';
import { call, act } from '@/lib/store.js';
import { useT } from '@/lib/i18n.js';
import { notifyOk, notifyError } from '@/lib/notify.js';
import { errorText } from '@/lib/utils.js';

const lines = (text) => String(text ?? '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
const toForm = (s) => ({ files: (s?.copyFiles ?? []).join('\n'), setup: (s?.setup ?? []).join('\n'), command: s?.preview?.command ?? '', path: s?.preview?.path ?? '/' });
const BADGE = { ok: 'success', ask: 'secondary', deny: 'destructive' };

// Shell: the page's own card (PjCard), so this card draws like its neighbours.
export function ProjectCopiesCard({ p, Shell }) {
  const t = useT();
  const [form, setForm] = useState(null);
  const [verdicts, setVerdicts] = useState({ setup: [], preview: null });
  const [dirty, setDirty] = useState(false);
  const apply = (r) => { setForm(toForm(r.settings)); setVerdicts(r.verdicts ?? { setup: [], preview: null }); setDirty(false); };
  useEffect(() => { let alive = true; call('projects.copySettings', { name: p.name }).then((r) => alive && apply(r)).catch((e) => { if (alive) notifyError(errorText(e)); }); return () => { alive = false; }; }, [p.name]);
  const set = (patch) => { setForm((f) => ({ ...f, ...patch })); setDirty(true); };
  const save = async () => {
    const r = await act(call('projects.setCopySettings', { name: p.name, settings: { copyFiles: lines(form.files), setup: lines(form.setup), preview: { command: form.command.trim(), path: form.path.trim() || '/' } } }));
    if (r) { apply(r); notifyOk(t('projects.copies.saved')); }
  };
  const suggest = async () => {
    const s = await act(call('projects.copySuggest', { name: p.name }));
    if (!s) return;
    if (!s.copyFiles.length && !s.setup.length && !s.preview.command) { notifyOk(t('projects.copies.empty')); return; }
    set({ files: s.copyFiles.join('\n') || form.files, setup: s.setup.join('\n') || form.setup, command: s.preview.command || form.command });
  };
  const approve = async (command) => { const r = await act(call('projects.copyApprove', { name: p.name, command })); if (r) setVerdicts(r.verdicts); };
  if (!form) return null;
  const rows = [...verdicts.setup, ...(verdicts.preview ? [verdicts.preview] : [])].filter((v) => v.state !== 'ok' || !dirty);
  return (
    <Shell icon={CopyPlus} title={t('projects.copies.title')} data-testid="project-copies"
      aside={<Button variant="outline" onClick={suggest} data-testid="project-copies-suggest">{t('projects.copies.suggest')}</Button>}>
      <p className="text-muted-foreground text-caption">{t('projects.copies.desc')}</p>
      <Field label={t('projects.copies.files')} hint={t('projects.copies.filesHint')}><Textarea rows={2} value={form.files} onChange={(e) => set({ files: e.target.value })} data-testid="project-copies-files" /></Field>
      <p className="text-warning-ink text-caption" data-testid="project-copies-warn">{t('projects.copies.warn')}</p>
      <Field label={t('projects.copies.setup')} hint={t('projects.copies.setupHint')}><Textarea rows={2} value={form.setup} onChange={(e) => set({ setup: e.target.value })} data-testid="project-copies-setup" /></Field>
      <Field label={t('projects.copies.preview')} hint={t('projects.copies.previewHint')}><Input value={form.command} onChange={(e) => set({ command: e.target.value })} data-testid="project-copies-preview" /></Field>
      <Field label={t('projects.copies.previewPath')}><Input value={form.path} onChange={(e) => set({ path: e.target.value })} data-testid="project-copies-path" /></Field>
      {!dirty && rows.length ? rows.map((v) => (
        <div key={v.command} className="flex items-center gap-2 text-control" data-testid="project-copies-verdict">
          <code className="grow truncate font-mono text-caption" title={v.reason || v.command}>{v.command}</code>
          <Badge variant={BADGE[v.state] ?? 'secondary'}>{t(`projects.copies.${v.state}`)}</Badge>
          {v.state === 'ask' ? <Button size="xs" variant="outline" onClick={() => approve(v.command)} data-testid="project-copies-approve">{t('projects.copies.approve')}</Button> : null}
        </div>
      )) : null}
      <div className="mt-1 flex justify-end"><Button onClick={save} disabled={!dirty} data-testid="project-copies-save">{t('projects.copies.save')}</Button></div>
    </Shell>
  );
}
