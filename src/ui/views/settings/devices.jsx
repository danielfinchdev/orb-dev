// Ajustes: Android, the phone and the browser linked with this PC (Magic Link), and «Este móvil».
import { useEffect, useRef, useState } from 'react';
import { notifyInfo } from '@/lib/notify.js';
import QRCode from 'qrcode';
import { FolderOpen, Smartphone, PictureInPicture2, QrCode, Play, ExternalLink, Copy } from 'lucide-react';
import { PageHeader, PageBody } from '@/components/page.jsx';
import { confirm, form } from '@/components/dialogs.jsx';
import { Button } from '@/components/ui/button.jsx';
import { Badge, Card, CardContent, CardHeader, CardTitle, CardDescription, Field, Input, PathText, Spinner } from '@/components/ui/basic.jsx';
import { ListRow } from '@/components/ui/primitives.jsx';
import { Switch, BubbleTip } from '@/components/ui/overlay.jsx';
import { call, act, bridge } from '@/lib/store.js';
import { cn, fmtTime } from '@/lib/utils.js';
import { useT } from '@/lib/i18n.js';
import { unlockCore } from '@/lib/core-access.js';
import { save, Row, previewOf, MoreOptions, Block, Panel, Setting, Stack, CardFoot, Hint } from './rows.jsx';
import { quiet } from '@/lib/quiet.js';

// the pairing of «Emparejar móvil»: Android's QR (Depuración inalámbrica) that the engine waits for on the
// network, or the six-digit code by hand. unlock: the master password's token (pairing gives the agents a way in).
function PairPanel({ v, set }) {
  const t = useT();
  const [st, setSt] = useState(null); const [svg, setSvg] = useState('');
  // false once the panel left the QR view: a pairing that starts after that is cancelled at once.
  const alive = useRef(true);
  // A cancelled password or a failed start leaves an error state (with its retry button), never a spinner for ever.
  const failed = { state: 'error', error: t('app.loadFailed') };
  const start = async () => {
    setSt(null); setSvg('');
    const unlock = await unlockCore('androidPair'); if (!unlock) { if (alive.current) setSt(failed); return; }
    const r = await act(call('android.pairStart', { unlock }));
    if (!alive.current) { if (r) call('android.pairCancel').catch(quiet); return; }
    if (!r) { setSt(failed); return; }
    setSt(r); setSvg(await QRCode.toString(r.qr, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }));
  };
  useEffect(() => { alive.current = true; if (!v.manual) start(); return () => { alive.current = false; call('android.pairCancel').catch(quiet); }; }, [v.manual]);
  useEffect(() => {
    if (st?.state !== 'waiting' && st?.state !== 'pairing') return undefined;
    const id = setInterval(() => { call('android.pairState').then(setSt).catch(quiet); }, 1500);
    return () => clearInterval(id);
  }, [st?.state]);
  if (v.manual) return (
    <div className="grid gap-3">
      <p className="text-muted-foreground text-sm">{t('settings.android.manualSteps')}</p>
      <Field label={t('settings.android.address')}><Input value={v.address} onChange={(e) => set({ address: e.target.value.trim() })} placeholder="192.168.1.20:37000" autoFocus data-testid="android-pair-address" /></Field>
      <Field label={t('settings.android.code')}><Input value={v.code} inputMode="numeric" maxLength={6} onChange={(e) => set({ code: e.target.value.replace(/\D/g, '') })} data-testid="android-pair-code" /></Field>
      <Field label={t('settings.android.connectAddress')} hint={t('settings.android.connectHint')}><Input value={v.connect} onChange={(e) => set({ connect: e.target.value.trim() })} placeholder="192.168.1.20:41000" /></Field>
    </div>
  );
  const label = { waiting: 'settings.android.waiting', pairing: 'settings.android.pairing', done: 'settings.android.paired', expired: 'settings.android.expired' }[st?.state];
  return (
    <div className="grid justify-items-center gap-3">
      {svg ? <div className="size-56 rounded-xl bg-white p-2 [&_svg]:size-full" data-testid="android-pair-qr" dangerouslySetInnerHTML={{ __html: svg }} /> : <div className="grid size-56 place-items-center"><Spinner /></div>}
      <div className={cn('flex items-center gap-2 text-sm', st?.state === 'error' && 'text-destructive')} data-testid="android-pair-state">
        {st?.state === 'waiting' || st?.state === 'pairing' ? <Spinner /> : null}{st?.state === 'error' ? st.error : label ? t(label) : null}
      </div>
      {st?.state === 'expired' || st?.state === 'error' ? <Button size="sm" variant="outline" onClick={start}>{t('settings.android.retry')}</Button> : null}
      <Button size="sm" variant="ghost" onClick={() => set({ manual: true })} data-testid="android-pair-manual">{t('settings.android.manual')}</Button>
    </div>
  );
}

// Ajustes › Android: the phone the agents test apps on (paired here, used in a chat with «Usar mi móvil Android») and
// Google's platform-tools, downloaded into core\herramientas\adb the first time.
// Phones this PC can find by itself (Tailscale, the wifi) and a way to connect to one; the address by hand stays behind a disclosure.
function FindPhones({ onLinked }) {
  const t = useT();
  const [list, setList] = useState(null);
  const [link, setLink] = useState({ state: 'idle' });
  const [hand, setHand] = useState('');
  const search = () => { setList(null); call('android.discover').then(setList).catch(() => setList([])); };
  useEffect(search, []);
  useEffect(() => {
    if (link.state !== 'connecting' && link.state !== 'unauthorized') return undefined;
    // The link may have been started by another screen (or an earlier one): its end, done or failed, is shown here too.
    const id = setInterval(() => {
      call('android.connectState').then((r) => {
        if (r.state === 'connecting' || r.state === 'unauthorized') setLink(r);
        else if (r.state === 'error') setLink({ state: 'error', address: r.address, error: r.error ?? t('app.loadFailed') });
        else { setLink(r.state === 'done' ? r : { state: 'idle' }); onLinked(); search(); }
      }).catch(quiet);
    }, 1000);
    return () => clearInterval(id);
  }, [link.state]);
  const busy = link.state === 'connecting' || link.state === 'unauthorized';
  const connect = async (address) => {
    const unlock = await unlockCore('androidPair'); if (!unlock) return;
    setLink({ state: 'connecting', address });
    try { await call('android.connectAddress', { address, unlock }); setLink({ state: 'done', address }); onLinked(); search(); } catch (e) {
      // Another connection is already running: follow it instead of reporting an error.
      if (/linkBusy/.test(e.code ?? '') || e.message === t('msg.android.linkBusy')) setLink({ state: 'connecting', address });
      else setLink({ state: 'error', address, error: e.message });
    }
  };
  const status = link.state === 'unauthorized' ? t('settings.android.waitPhone') : link.state === 'connecting' ? t('settings.android.connecting') : link.state === 'done' ? t('settings.android.linked') : link.state === 'error' ? link.error : null;
  return (
    <div className="border-border border-t" data-testid="android-found">
      <Stack>
        <div className="flex items-center justify-between gap-2"><span className="text-control font-medium">{t('settings.android.found')}</span><button type="button" className="text-muted-foreground text-xs underline" onClick={search} data-testid="android-search">{t('settings.android.searchAgain')}</button></div>
        {list === null ? <Hint>{t('settings.android.searching')}</Hint> : list.length ? list.map((c) => (
          <ListRow key={c.address} className="border-border rounded-none not-first:border-t" leading={<Smartphone className="text-muted-foreground size-4 shrink-0" />} title={c.name}
            meta={<span>{t(c.source === 'tailscale' ? 'settings.android.viaTailscale' : 'settings.android.viaWifi')}</span>}
            trailing={<Button size="xs" variant="outline" disabled={busy} onClick={() => connect(c.address)}>{t('settings.android.connect')}</Button>} />
        )) : <Hint>{t('settings.android.noneFound')}</Hint>}
        <details className="text-control">
          <summary className="text-muted-foreground cursor-pointer text-xs">{t('settings.android.byHand')}</summary>
          <div className="mt-2 flex items-center gap-2">
            <Input value={hand} onChange={(e) => setHand(e.target.value.trim())} placeholder={t('settings.android.addressPlaceholder')} data-testid="android-connect-address" />
            <Button size="sm" disabled={busy || !hand} onClick={() => connect(hand)} data-testid="android-connect">{t('settings.android.connect')}</Button>
          </div>
        </details>
        {status ? <Hint className={cn(link.state === 'error' && 'text-destructive')} data-testid="android-link-status">{status}</Hint> : null}
      </Stack>
    </div>
  );
}

export function AndroidCard() {
  const t = useT();
  const [st, setSt] = useState(null);
  const [phones, setPhones] = useState([]);
  const [emus, setEmus] = useState(null); // { sdk, avds } of this PC's Android SDK
  const [tools, setTools] = useState(null); // Flutter, the Android SDK and a JDK as they are (engine/dev-tools.mjs)
  const load = () => call('android.status').then(setSt).catch(() => setSt(null));
  const loadPhones = () => call('android.devices').then(setPhones).catch(() => setPhones([]));
  useEffect(() => { load(); const id = setInterval(load, st?.state === 'downloading' ? 1500 : 15000); return () => clearInterval(id); }, [st?.state]);
  useEffect(() => { loadPhones(); const id = setInterval(loadPhones, 15000); return () => clearInterval(id); }, []);
  useEffect(() => { call('android.emulators').then(setEmus).catch(() => setEmus(null)); }, []);
  useEffect(() => { call('devtools.check').then(setTools).catch(() => setTools(null)); }, []);
  // Starting one asks for the master password, as pairing a phone: the agents with the phone may then use it.
  const startEmulator = async (avd) => {
    const unlock = await unlockCore('androidEmulator'); if (!unlock) return;
    const r = await act(call('android.emulatorStart', { avd, unlock }));
    if (r) { notifyInfo(r); setTimeout(loadPhones, 30_000); }
  };
  const pair = async () => {
    await form(t('settings.android.pair'), {
      description: t('settings.android.pairSteps'), initial: { manual: false, address: '', code: '', connect: '' },
      body: (v, set) => <PairPanel v={v} set={set} />,
      ok: t('settings.android.pairButton'),
      onOk: async (v) => {
        if (!v.manual) return true;
        const unlock = await unlockCore('androidPair'); if (!unlock) throw new Error(t('msg.master.needUnlock'));
        return call('android.pairCode', { address: v.address, code: v.code, connect: v.connect || undefined, unlock });
      }
    });
    loadPhones(); load();
  };
  const forget = async (p) => { if (await confirm(t('settings.android.forget'), t('settings.android.forgetBody'), { ok: t('settings.android.forget'), danger: true })) { await act(call('android.forget', { serial: p.serial ?? undefined, host: p.host ?? undefined })); loadPhones(); } };
  if (!st) return null;
  const label = st.ready ? t('settings.android.ready') : st.state === 'downloading' ? t('settings.android.downloading') : st.state === 'error' ? t('settings.android.error', { error: st.error }) : t('settings.android.missing');
  return (
    <>
      <Block title={t('settings.android')} note={t('settings.androidDesc')} data-testid="android-card">
        <Panel>
          <Setting label="adb" hint={<><span className={cn(st.state === 'error' && 'text-destructive')}>{st.ready ? t('settings.adbHint') : label}</span><PathText path={st.dir} className="block" /></>}>
            {st.ready ? (
              <>
                <Badge variant="success">{t('settings.android.ready')}</Badge>
                <BubbleTip title={t('settings.open')}><Button size="icon-sm" variant="ghost" onClick={() => act(bridge.openPath(st.dir))} aria-label={t('settings.open')}><FolderOpen /></Button></BubbleTip>
              </>
            ) : st.state !== 'downloading' ? <Button size="sm" variant="outline" onClick={async () => { setSt({ ...st, state: 'downloading' }); const r = await act(call('android.install')); if (r) setSt(r); else load(); }}>{t('settings.android.download')}</Button> : <Spinner />}
          </Setting>
          <div className="border-border border-t" data-testid="android-phones">
            {phones.length ? phones.map((p) => (
              <ListRow key={`${p.guid ?? ''}${p.serial ?? p.host}`} className="border-border rounded-none not-first:border-t" leading={<Smartphone className="text-muted-foreground size-4 shrink-0" />} title={p.model ?? p.host}
                meta={<span className={cn(p.connected && 'text-success')}>{t(p.connected ? 'settings.android.connected' : 'settings.android.offline')}</span>}
                trailing={(
                  <div className="flex items-center gap-1.5">
                    {p.connected ? <Button size="xs" variant="outline" onClick={async () => { await act(call('android.disconnect', { serial: p.serial })); loadPhones(); }}>{t('settings.android.disconnect')}</Button> : null}
                    <Button size="xs" variant="outline" onClick={() => forget(p)}>{t('settings.android.forget')}</Button>
                  </div>
                )} />
            )) : <Stack><Hint>{t('settings.android.noDevices')}</Hint></Stack>}
          </div>
          <Setting label={t('settings.android.pair')} hint={t('settings.android.pairSteps')} className="border-t"><Button size="sm" onClick={pair} data-testid="android-pair"><QrCode />{t('settings.android.pair')}</Button></Setting>
          {st.ready ? <FindPhones onLinked={loadPhones} /> : null}
          {emus ? (
            <div className="border-border border-t" data-testid="android-emulators">
              {!emus.sdk ? <Stack><Hint>{t('settings.android.noEmulator')}</Hint></Stack>
                : emus.avds.length ? emus.avds.map((avd) => (
                  <Setting key={avd} label={t('settings.android.emulators')} hint={avd.replace(/_/g, ' ')} className="not-first:border-t">
                    <Button size="sm" variant="outline" onClick={() => startEmulator(avd)}><Play />{t('settings.android.startEmulator')}</Button>
                  </Setting>
                )) : <Stack><Hint>{t('settings.android.noAvds')}</Hint></Stack>}
            </div>
          ) : null}
        </Panel>
      </Block>
      {tools ? (
        <Block title={t('settings.devtools.title')} data-testid="dev-tools">
          <Panel>
            {tools.map((x) => (
              <Setting key={x.id} label={x.label} data-testid="dev-tool" data-found={x.path ? 'yes' : 'no'}
                hint={x.path || x.missing.length ? <>{x.path ? <PathText path={x.path} className="block" /> : null}{x.missing.map((m) => <span key={m} className="block truncate">{t('settings.devtools.gone', { path: m })}</span>)}</> : (x.inCore ? t('settings.devtools.inCore') : null)}>
                <Badge variant={x.path ? 'success' : 'warning'}>{t(x.path ? 'settings.devtools.installed' : x.inCore ? 'settings.devtools.inCore' : 'settings.devtools.missing')}</Badge>
                {x.path ? null : <Button size="sm" variant="outline" onClick={() => bridge.openExternal(x.url)}><ExternalLink />{t('settings.devtools.how')}</Button>}
              </Setting>
            ))}
          </Panel>
        </Block>
      ) : null}
    </>
  );
}

// Phone access, as the mock-up draws it: the on/off, each way in with its address and a button to copy it, and what a locked
// phone shows. The switches that turn each way on (and the screenshots) are in «Más opciones», next to the pairing options
// that arrive in `more`; the QR and the linked devices are in Magic Link, above.
export function MobileCard({ more = null }) {
  const t = useT();
  const [st, setSt] = useState(null);
  const [failed, setFailed] = useState(false);
  const load = () => call('remote.status').then((s) => { setSt(s); setFailed(false); }).catch((e) => { quiet(e); setFailed(true); });
  useEffect(() => { load(); }, []);
  const configure = async (patch) => { const r = await act(call('remote.configure', patch)); if (r) setSt(r); };
  if (!st) {
    return (
      <>
        {failed ? (
          <Block title={t('settings.mobile')} data-testid="mobile-card-failed">
            <Panel><Setting label={<span role="alert">{t('app.loadFailed')}</span>}><Button size="sm" variant="outline" onClick={load} data-testid="mobile-retry">{t('app.retry')}</Button></Setting></Panel>
          </Block>
        ) : null}
        <MoreOptions testid="link-more-options">{more}</MoreOptions>
      </>
    );
  }
  const route = (kind) => st.routes?.find((r) => r.kind === kind);
  const via = (kind) => {
    const r = route(kind);
    const usable = st.enabled && st[kind] && r?.url;
    const e = st.entries?.find((x) => x.tipo === kind);
    // how this way in is doing: when it last worked, and the last failure if it is not open now
    const diag = !st.enabled || !st[kind] || !e ? null : e.abierta ? t('settings.mobileEntryOk', { when: fmtTime(e.ultimoOk) })
      : `${e.ultimoError ? t('settings.mobileEntryFail', { error: e.ultimoError }) : t('settings.mobileEntryClosed')} ${e.ultimoOk ? t('settings.mobileEntryLast', { when: fmtTime(e.ultimoOk) }) : t('settings.mobileEntryNever')}`;
    const base = st.enabled && st[kind] && !r ? t('settings.mobileUnavailable') : kind === 'wifi' ? t('settings.mobileWifiHint') : t('settings.mobileTsHint');
    const hint = diag ? <>{base}<span className="block" data-testid={`mobile-${kind}-status`}>{diag}</span></> : base;
    return (
      <Setting key={kind} label={t(kind === 'wifi' ? 'settings.mobileWifi' : 'settings.mobileTs')} hint={hint}>
        {usable ? <><code className="text-muted-foreground font-mono text-caption cursor-text select-text" data-testid={`mobile-${kind}-address`}>{r.url.replace(/^https?:\/\//, '')}</code><Button size="sm" variant="outline" onClick={() => navigator.clipboard?.writeText(r.url).then(() => notifyInfo(t('settings.addressCopied'))).catch(quiet)} data-testid={`mobile-${kind}-copy`}><Copy />{t('settings.copyAddress')}</Button></> : null}
      </Setting>
    );
  };
  return (
    <>
      <Block title={t('settings.mobile')} note={t('settings.mobileDesc')} data-testid="mobile-card">
        <Panel>
          <Row label={t('settings.mobileAccess')} hint={st.enabled && !st.running ? st.error : t('settings.mobileAccessHint')}><Switch checked={st.enabled} onCheckedChange={async (enabled) => { const r = await act(call('remote.enable', { enabled })); if (r) setSt(r); }} /></Row>
          {st.enabled ? <>{via('wifi')}{via('tailscale')}</> : null}
          {st.enabled && st.error && st.running ? <Stack className="border-border border-t"><Hint>{st.error}</Hint></Stack> : null}
          {/* a switch: on shows the start of the message, off shows nothing; the values saved are the same two */}
          {st.enabled ? (
            <Row label={t('settings.mobilePreview')} hint={t(`settings.mobilePreview.${previewOf(st.preview)}Hint`)}>
              <Switch checked={previewOf(st.preview) === 'chat'} onCheckedChange={(on) => configure({ preview: on ? 'chat' : 'none' })} data-testid="mobile-preview" aria-label={t('settings.mobilePreview')} />
            </Row>
          ) : null}
        </Panel>
      </Block>
      <MoreOptions testid="link-more-options">
        {more}
        {st.enabled ? (
          <Panel>
            {['wifi', 'tailscale'].map((kind) => (
              <Row key={kind} label={t(kind === 'wifi' ? 'settings.mobileWifi' : 'settings.mobileTs')} hint={t('settings.mobileWayHint')}>
                <Switch data-testid={`mobile-${kind}`} checked={st[kind]} onCheckedChange={(on) => configure({ [kind]: on })} />
              </Row>
            ))}
            <Row label={t('settings.mobileScreenshot')} hint={t('settings.mobileScreenshotHint')}>
              <Switch data-testid="mobile-screenshot" checked={st.screenshot !== false} onCheckedChange={(screenshot) => configure({ screenshot })} />
            </Row>
          </Panel>
        ) : null}
      </MoreOptions>
    </>
  );
}

// On the phone itself: install it as an app and turn its notifications on (https only).
function PhoneCard() {
  const t = useT();
  const p = bridge.push;
  const [on, setOn] = useState(() => p?.enabled() ?? false);
  if (!p) return null;
  const installed = p.installed();
  return (
    <Card data-testid="phone-card">
      <CardHeader className="flex-row items-start gap-3 [&>svg]:mt-0.5 [&>svg]:shrink-0"><Smartphone className="text-primary-text size-5" /><div><CardTitle>{t('settings.phone')}</CardTitle><CardDescription>{installed ? t('settings.phoneInstalled') : t(p.ios() ? 'settings.phoneInstallIos' : 'settings.phoneInstallAndroid')}</CardDescription></div></CardHeader>
      <CardContent className="grid gap-2">
        {p.supported() && (installed || !p.ios()) ? (
          <Row label={t('settings.phonePush')} hint={t(p.whenClosed?.() === false ? 'settings.phonePushHintApp' : 'settings.phonePushHint')}>
            <Switch checked={on} onCheckedChange={async (next) => { const r = await act(next ? p.enable() : p.disable()); if (r !== undefined) setOn(r); }} />
          </Row>
        ) : <p className="text-muted-foreground text-sm">{t(p.supported() ? 'settings.phonePushInstallFirst' : 'settings.phonePushNeedsHttps')}</p>}
      </CardContent>
    </Card>
  );
}

// The agents' browser: real pages the agents drive with the orb_browser_* tools, shown live in a little window.
export function BrowserCard({ c }) {
  const t = useT();
  const on = c.browser?.enabled !== false; const pip = c.ui?.pip !== false;
  return (
    <Block title={t('settings.browser')} note={t('settings.browserDesc')}>
      <Panel>
        <Row label={t('settings.browse')} hint={t('settings.browseHint')}><Switch checked={on} onCheckedChange={(enabled) => save({ browser: { enabled } })} /></Row>
        <Row label={t('settings.pip')} hint={t('settings.pipHint')}><Switch checked={pip} disabled={!on} onCheckedChange={(v) => save({ ui: { pip: v } })} /></Row>
        {bridge.showBrowser ? (
          <CardFoot className="justify-start" data-testid="live-window">
            <Button size="sm" variant="outline" disabled={!on || !pip} onClick={async () => { const r = await bridge.showBrowser(); if (!r?.tabs?.length) notifyInfo(t('settings.noBrowserUse')); }}><PictureInPicture2 />{t('settings.showPip')}</Button>
          </CardFoot>
        ) : null}
      </Panel>
    </Block>
  );
}

// The phone's own page («Este móvil»): Ajustes stays on the PC, but each phone installs itself and turns its notifications on.
export function PhoneView() {
  const t = useT();
  return (
    <>
      <PageHeader icon={<Smartphone className="text-primary-text size-5" />} title={t('settings.phone')} />
      <PageBody><div className="mx-auto grid max-w-xl gap-4"><PhoneCard /></div></PageBody>
    </>
  );
}
