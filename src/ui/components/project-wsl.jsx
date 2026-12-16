// «WSL» of the project page: run Claude Code inside a WSL 2 distribution. Off by default and offered only when this PC has one;
// turning it on makes Orb check the distro first (Claude Code, git and the push block) and say why when it cannot.
import { useEffect, useState } from 'react';
import { Terminal } from 'lucide-react';
import { Field } from '@/components/ui/basic.jsx';
import { Button } from '@/components/ui/button.jsx';
import { call, act } from '@/lib/store.js';
import { useT } from '@/lib/i18n.js';
import { notifyOk, notifyError } from '@/lib/notify.js';
import { errorText } from '@/lib/utils.js';

export function ProjectWslCard({ p, Shell }) {
  const t = useT();
  const [info, setInfo] = useState(null);
  const [pick, setPick] = useState('');
  useEffect(() => { let alive = true; call('projects.wsl', { name: p.name }).then((r) => { if (alive) { setInfo(r); setPick(r.distro ?? r.distros[0] ?? ''); } }).catch((e) => { if (alive) notifyError(errorText(e)); }); return () => { alive = false; }; }, [p.name]);
  if (!info || (!info.enabled && !info.distros.length)) return null;
  const apply = async (distro) => {
    const r = await act(call('projects.setWsl', { name: p.name, distro }));
    if (r) { setInfo(r); notifyOk(t(distro ? 'projects.wsl.saved' : 'projects.wsl.off')); }
  };
  return (
    <Shell icon={Terminal} title={t('projects.wsl.title')} data-testid="project-wsl">
      <p className="text-muted-foreground text-caption">{t('projects.wsl.desc')}</p>
      <p className="text-warning-ink text-caption" data-testid="project-wsl-experimental">{t('projects.wsl.experimental')}</p>
      <p className="text-muted-foreground text-caption" data-testid="project-wsl-help">{t('projects.wsl.interopHelp')}</p>
      <Field label={t('projects.wsl.distro')}>
        <select className="border-border bg-background h-8 rounded-ctl border px-2 text-control" value={pick} disabled={info.enabled} onChange={(e) => setPick(e.target.value)} data-testid="project-wsl-distro">
          {info.distros.map((d) => <option key={d} value={d}>{d}</option>)}
        </select>
      </Field>
      <p className="text-muted-foreground text-caption" data-testid="project-wsl-only-claude">{info.onlyClaude}</p>
      <div className="mt-1 flex justify-end">
        {info.enabled
          ? <Button variant="outline" onClick={() => apply(null)} data-testid="project-wsl-off">{t('projects.wsl.turnOff')}</Button>
          : <Button onClick={() => apply(pick)} disabled={!pick} data-testid="project-wsl-on">{t('projects.wsl.use')}</Button>}
      </div>
    </Shell>
  );
}
