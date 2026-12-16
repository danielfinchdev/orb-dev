// «Ver la web de esta copia» for a task that works in its own separate copy (an isolated task): the same preview the chat's
// copy bar offers (engine: copies.state / copies.preview / copies.stopPreview with `task`). Only this PC's window.
import { useCallback, useEffect, useState } from 'react';
import { Globe } from 'lucide-react';
import { Button } from '@/components/ui/button.jsx';
import { call, act, fullPc } from '@/lib/store.js';
import { useT } from '@/lib/i18n.js';
import { quiet } from '@/lib/quiet.js';

export function TaskCopyWeb({ task, className }) {
  const t = useT();
  const here = fullPc() && Boolean(task?.branch && task?.workdir) && task.status !== 'running';
  const [r, setR] = useState({ status: 'none', hasPreview: false });
  const load = useCallback(() => call('copies.state', { task: task.id }).then(setR).catch((e) => { quiet(e); setR({ status: 'none', hasPreview: false }); }), [task?.id]);
  useEffect(() => { if (here) load(); }, [here, load]);
  useEffect(() => { if (!here || r.status !== 'preparing') return undefined; const timer = setInterval(load, 2000); return () => clearInterval(timer); }, [here, r.status, load]);
  // the phone cannot open this PC's preview port: say so instead of leaving the copy without an explanation
  if (!fullPc() && task?.branch && task?.workdir) return <p className={className} data-testid="task-copy-web-pc"><span className="text-muted-foreground text-caption">{t('copy.pcOnlyWeb')}</span></p>;
  if (!here || !r.hasPreview) return null;
  return (
    <div className={className} data-testid="task-copy-web">
      {r.status === 'preparing' ? <span className="text-muted-foreground text-caption" role="status" aria-live="polite">{t('copy.preparing')}</span> : null}
      {r.preview
        ? <Button variant="outline" onClick={async () => { await act(call('copies.stopPreview', { task: task.id })); load(); }} data-testid="task-copy-web-stop"><Globe className="size-3.5" />{t('copy.stopWeb')}</Button>
        : <Button variant="outline" disabled={r.status === 'preparing'} onClick={async () => { await act(call('copies.preview', { task: task.id })); load(); }} data-testid="task-copy-web-open"><Globe className="size-3.5" />{t('copy.viewWeb')}</Button>}
    </div>
  );
}
