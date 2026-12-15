// the private card of a secret an agent asked for (orb_request_secret, src/engine/security/agent-secrets.mjs).
// Only in this PC's window: the value typed here goes to the engine once, which gives it to the command shown on the card;
// it never shows in the chat. Saving it in the vault, or using the one saved, asks for the master password.
import { useEffect, useState } from 'react';
import { KeyRound, ShieldAlert } from 'lucide-react';
import { unlockCore } from '@/lib/core-access.js';
import { Button } from '@/components/ui/button.jsx';
import { Input } from '@/components/ui/basic.jsx';
import { Checkbox } from '@/components/ui/overlay.jsx';
import { call, act, bridge, fullPc } from '@/lib/store.js';
import { AGENT } from '@/lib/labels.js';
import { useT } from '@/lib/i18n.js';
import { quiet } from '@/lib/quiet.js';

function SecretCard({ r }) {
  const t = useT();
  const [value, setValue] = useState('');
  const [save, setSave] = useState(false);
  const [busy, setBusy] = useState(false);
  const answer = async (params, action) => {
    // No `request`: a phone cannot approve this, only the password opens an agent's saved secret.
    const unlock = action ? await unlockCore(action) : null;
    if (action && !unlock) return;
    setBusy(true);
    try { if (await act(call('secrets.answer', { id: r.id, ...params, ...(unlock ? { unlock } : {}) }))) setValue(''); } finally { setBusy(false); }
  };
  const keep = save && r.canSave === true;
  const send = () => { if (value) answer({ value, save: keep }, keep ? 'secretSave' : null); };
  return (
    <form className="bg-card grid gap-2.5 rounded-xl border px-3.5 py-3 text-control" data-testid="secret-card" autoComplete="off" onSubmit={(e) => { e.preventDefault(); send(); }}>
      <div className="flex items-center gap-2 font-medium"><KeyRound className="text-muted-foreground size-4 shrink-0" />{t('secrets.title', { agent: AGENT[r.agent] ?? r.agent, name: r.name })}</div>
      <p className="text-muted-foreground">{r.reason}</p>
      {/* the whole command and folder, never cut: it is what the user is agreeing to */}
      <dl className="bg-muted grid max-h-48 gap-1 overflow-auto rounded-lg px-2.5 py-2 text-xs" data-testid="secret-command">
        <dt className="text-muted-foreground">{t('secrets.command')}</dt><dd className="font-mono break-all whitespace-pre-wrap select-text">{r.command}</dd>
        <dt className="text-muted-foreground">{t('secrets.program')}</dt><dd className="font-mono break-all select-text">{r.program}</dd>
        <dt className="text-muted-foreground">{t('secrets.folder')}</dt><dd className="font-mono break-all select-text">{r.cwd}</dd>
      </dl>
      <p className="text-xs">{r.env ? t('secrets.viaEnv', { env: r.env }) : t('secrets.viaStdin')} {t('secrets.receives')}</p>
      {r.warning ? <p className="text-warning-ink text-xs font-medium" data-testid="secret-guard">{t('secrets.guard', { reason: r.warning })}</p> : null}
      <p className="text-warning-ink flex items-start gap-1.5 text-xs font-medium" data-testid="secret-warn"><ShieldAlert className="mt-px size-3.5 shrink-0" />{t('secrets.warn')}</p>
      <Input type="password" value={value} onChange={(e) => setValue(e.target.value)} placeholder={r.name} autoComplete="new-password" spellCheck={false} maxLength={8192} aria-label={t('secrets.value')} data-testid="secret-value" />
      <div className="flex flex-wrap items-center gap-2">
        {r.canSave ? <label className="text-muted-foreground mr-auto flex cursor-pointer items-center gap-2"><Checkbox checked={save} onCheckedChange={(v) => setSave(v === true)} data-testid="secret-save" />{t('secrets.save')}</label> : <span className="mr-auto" />}
        {r.saved ? <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => answer({ saved: true }, 'secretSaved')} data-testid="secret-use-saved">{t('secrets.useSaved')}</Button> : null}
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => act(call('secrets.decline', { id: r.id }))} data-testid="secret-decline">{t('secrets.decline')}</Button>
        <Button type="submit" size="sm" disabled={busy || !value} data-testid="secret-send">{t('secrets.send')}</Button>
      </div>
      <p className="text-muted-foreground text-xs">{t('secrets.note')}</p>
    </form>
  );
}

// The requests of one conversation waiting for an answer.
export function SecretCards({ sessionId }) {
  const [list, setList] = useState([]);
  useEffect(() => {
    if (!fullPc()) return undefined;
    let alive = true;
    const mine = (r) => r?.session === String(sessionId);
    call('secrets.pending').then((all) => { if (alive) setList((all ?? []).filter(mine)); }).catch(quiet);
    const offAsk = bridge.on('secret:request', (r) => { if (mine(r)) setList((prev) => [...prev.filter((x) => x.id !== r.id), r]); });
    const offDone = bridge.on('secret:done', (r) => setList((prev) => prev.filter((x) => x.id !== r?.id)));
    return () => { alive = false; offAsk(); offDone(); };
  }, [sessionId]);
  if (!list.length) return null;
  return <div className="mx-auto grid w-full max-w-3xl shrink-0 gap-2 px-5 pb-2">{list.map((r) => <SecretCard key={r.id} r={r} />)}</div>;
}
