// pictures an agent makes (Codex image_gen) inside the conversation: a preview, and a viewer to look at it big, mark
// a zone with the mouse and say what to change there (the agent gets the picture and a copy with the zone outlined), and
// to save it in the project's imagenes folder.
import { useEffect, useRef, useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Download, Expand, Crop, Send, X, Minus, Plus, Maximize2, FolderDown, Copy, Crosshair, Trash2 } from 'lucide-react';
import { Spinner } from './ui/basic.jsx';
import './image-window.css';
import { notifyError, notifyOk } from '@/lib/notify.js';
import { call, act, bridge, getState, setState, useStore } from '@/lib/store.js';
import { cn, errorText, baseName } from '@/lib/utils.js';
import { MIN_ZOOM, MAX_ZOOM, clampZoom, zoomIn, zoomOut, zoomByWheel, zoomLabel, panAfterZoom, clampPan, fitSize, toNatural, zoneBetween, zoneIsUsable, moveZone, resizeZone, nudgeZone, centeredZone, zonePercent, zoneStyle, dimPath } from '@/lib/image-zone.js';
import { useT } from '@/lib/i18n.js';

function useImage(file) {
  const [src, setSrc] = useState(null);
  useEffect(() => { let alive = true; call('images.read', { path: file }).then((r) => alive && setSrc(r.dataUrl)).catch(() => alive && setSrc(false)); return () => { alive = false; }; }, [file]);
  return src;
}

export function GeneratedImage({ body, sessionId, project }) {
  const t = useT();
  const src = useImage(body.path);
  const [open, setOpen] = useState(false);
  if (src === false) return <div className="text-muted-foreground text-xs">{t('img.unavailable')}</div>;
  return (
    <div className="grid gap-1.5" data-testid="generated-image">
      <button type="button" className="group relative w-fit max-w-full cursor-zoom-in overflow-hidden rounded-xl border" onClick={() => setOpen(true)} aria-label={t('img.open')}>
        {src ? <img src={src} alt={body.prompt ?? ''} className={cn('block max-h-80 max-w-full object-contain', body.transparent && 'img-checker')} /> : <span className="grid size-40 place-items-center"><Spinner /></span>}
        <span className="bg-background/80 absolute top-2 right-2 grid size-7 place-items-center rounded-lg opacity-0 transition-opacity group-hover:opacity-100"><Expand className="size-4" /></span>
      </button>
      {/* what was asked for, in two lines (the whole prompt repeated under every picture filled the conversation). */}
      {body.prompt ? <div className="text-muted-foreground line-clamp-2 max-w-xl text-micro leading-snug" title={body.prompt}>{body.prompt}</div> : null}
      {open && src ? <ImageEditor src={src} body={body} sessionId={sessionId} project={project} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

// a picture of this PC linked from a message ("Ver imagen editada"): the same viewer, to look at it and save it.
export const openImage = (file) => setState({ imagePreview: { path: String(file) } });
export function ImagePreviewHost() {
  const preview = useStore((s) => s.imagePreview);
  return preview ? <ImagePreview key={preview.path} body={preview} onClose={() => setState({ imagePreview: null })} /> : null;
}
function ImagePreview({ body, onClose }) {
  const t = useT();
  const src = useImage(body.path);
  useEffect(() => { if (src === false) { notifyError(t('img.unavailable')); onClose(); } }, [src]); // eslint-disable-line react-hooks/exhaustive-deps
  return src ? <ImageEditor src={src} body={body} sessionId={null} onClose={onClose} /> : null;
}

// The zone is a rectangle in the picture's own pixels; the marked copy dims what is outside it and outlines it.
function markedCopy(img, r) {
  const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
  const g = c.getContext('2d'); g.drawImage(img, 0, 0);
  g.fillStyle = 'rgba(0,0,0,0.45)';
  g.fillRect(0, 0, c.width, r.y); g.fillRect(0, r.y + r.h, c.width, c.height - r.y - r.h); g.fillRect(0, r.y, r.x, r.h); g.fillRect(r.x + r.w, r.y, c.width - r.x - r.w, r.h);
  g.strokeStyle = '#ff2d55'; g.lineWidth = Math.max(4, Math.round(c.width / 200)); g.strokeRect(r.x, r.y, r.w, r.h);
  return c.toDataURL('image/png');
}

// The stage's padding keeps the picture clear of the bar and of the floating box: the box is only there when a change can be asked.
const PAD = { edit: { top: 44, bottom: 140, side: 20 }, view: { top: 16, bottom: 16, side: 20 } };
const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const onlyInput = (e) => /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName ?? '');

// The clipboard takes PNG pictures only, so whatever the picture is it goes through a canvas first.
const canCopyImage = () => typeof globalThis.ClipboardItem !== 'undefined' && Boolean(navigator.clipboard?.write);
const pngBlob = (img) => new Promise((resolve, reject) => {
  const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
  c.getContext('2d').drawImage(img, 0, 0);
  c.toBlob((b) => (b ? resolve(b) : reject(new Error('empty'))), 'image/png');
});

function ImageEditor({ src, body, sessionId, project, onClose }) {
  const t = useT();
  const editable = Boolean(sessionId);
  const imgRef = useRef(null); const boxRef = useRef(null); const stageRef = useRef(null); const inputRef = useRef(null); const markRef = useRef(null); const zoneRef = useRef(null);
  const drag = useRef(null);
  const [nat, setNat] = useState({ w: 0, h: 0 });
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const [view, setView] = useState({ z: 1, x: 0, y: 0 }); // zoom relative to «Ajustar» and the pan in screen pixels
  const [zone, setZone] = useState(null); // in the picture's pixels
  const [panning, setPanning] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(null);
  const pad = editable ? PAD.edit : PAD.view;
  const room = { w: Math.max(0, stage.w - pad.side * 2), h: Math.max(0, stage.h - pad.top - pad.bottom) };
  const fit = fitSize(nat, room);
  const size = { w: fit.w * view.z, h: fit.h * view.z };
  const pan = clampPan({ x: view.x, y: view.y }, size, room);
  // the picture's resting centre: the middle of the room left by the bar and the floating box
  const shift = (pad.top - pad.bottom) / 2;

  // the stage exists only once the dialog's content has mounted in its portal (after this component's first effects), so
  // what needs it waits for its node
  const [stageEl, setStageEl] = useState(null);
  const stageNode = (el) => { stageRef.current = el; setStageEl(el); };
  useEffect(() => {
    if (!stageEl) return undefined;
    const measure = () => setStage({ w: stageEl.clientWidth, h: stageEl.clientHeight });
    measure();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    ro?.observe(stageEl);
    return () => ro?.disconnect();
  }, [stageEl]);

  // zooming around a screen point keeps the spot under it where it was; without a point it zooms around the centre
  const zoomTo = (next, at = { x: 0, y: 0 }) => setView((v) => {
    const z = clampZoom(next(v.z));
    const p = clampPan(panAfterZoom({ x: v.x, y: v.y }, v.z, z, at), { w: fit.w * z, h: fit.h * z }, room);
    return { z, ...p };
  });
  const fitAgain = () => setView({ z: 1, x: 0, y: 0 });
  const fromCentre = (e) => { const r = stageRef.current.getBoundingClientRect(); return { x: e.clientX - (r.left + r.width / 2), y: e.clientY - (r.top + r.height / 2 + shift) }; };
  // the wheel is a native listener: React's own wheel handlers are passive and could not stop the page from scrolling
  const wheelRef = useRef(null);
  wheelRef.current = (e) => { e.preventDefault(); zoomTo((z) => zoomByWheel(z, e.deltaY), fromCentre(e)); };
  useEffect(() => {
    if (!stageEl) return undefined;
    const on = (e) => wheelRef.current(e);
    stageEl.addEventListener('wheel', on, { passive: false });
    return () => stageEl.removeEventListener('wheel', on);
  }, [stageEl]);

  const at = (e) => toNatural(e, boxRef.current.getBoundingClientRect(), nat);
  const startDrag = (e) => {
    if (e.button !== 0 && e.button !== 1) return;
    if (!nat.w) return;
    const handle = e.target.closest?.('[data-h]')?.dataset.h;
    const onZone = e.target.closest?.('.iw-zone');
    if (zone && handle) drag.current = { kind: 'resize', handle, zone0: zone };
    else if (zone && onZone && editable) drag.current = { kind: 'move', from: at(e), zone0: zone };
    else if (editable && e.button === 0 && (view.z <= 1 || e.shiftKey)) { const p = at(e); drag.current = { kind: 'new', from: p }; setZone({ x: p.x, y: p.y, w: 0, h: 0 }); }
    else if (view.z > 1 || size.w > room.w || size.h > room.h) { drag.current = { kind: 'pan', x: e.clientX, y: e.clientY, pan0: pan }; setPanning(true); }
    else return;
    stageRef.current.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  };
  const moveDrag = (e) => {
    const d = drag.current; if (!d) return;
    if (d.kind === 'pan') { setView((v) => ({ ...v, x: d.pan0.x + e.clientX - d.x, y: d.pan0.y + e.clientY - d.y })); return; }
    const p = at(e);
    if (d.kind === 'new') setZone(zoneBetween(d.from, p));
    else if (d.kind === 'move') setZone(moveZone(d.zone0, p.x - d.from.x, p.y - d.from.y, nat));
    else setZone(resizeZone(d.zone0, d.handle, p, nat));
  };
  const endDrag = () => {
    const d = drag.current; if (!d) return;
    drag.current = null; setPanning(false);
    if (d.kind === 'new') setZone((z) => (zoneIsUsable(z, nat) ? z : null));
  };
  const markWithKeyboard = () => { setZone(centeredZone(nat)); requestAnimationFrame(() => zoneRef.current?.focus()); };
  const clearZone = () => { setZone(null); requestAnimationFrame(() => (markRef.current ?? inputRef.current)?.focus()); };
  const zoneKeys = (e) => {
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); clearZone(); return; }
    const next = nudgeZone(zone, e.key, e.shiftKey, nat);
    if (next) { e.preventDefault(); setZone(next); }
  };
  const stageKeys = (e) => {
    if (e.target !== e.currentTarget) return;
    const step = { ArrowLeft: [40, 0], ArrowRight: [-40, 0], ArrowUp: [0, 40], ArrowDown: [0, -40] }[e.key];
    if (step) { e.preventDefault(); setView((v) => ({ ...v, x: v.x + step[0], y: v.y + step[1] })); }
  };
  // +, - and 0 work wherever the focus is in the window, except while typing a change
  const windowKeys = (e) => {
    if (onlyInput(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomTo(zoomIn); }
    else if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomTo(zoomOut); }
    else if (e.key === '0') { e.preventDefault(); fitAgain(); }
  };
  // Esc first drops the marked zone and only then closes the window
  const escape = (e) => { if (zone) { e.preventDefault(); clearZone(); } };

  // «Guardar en el proyecto» only when this chat (or the open project) has one.
  const projectName = project ?? getState().app?.activeProject?.name;
  const save = () => act(call('images.save', { path: body.path, project: projectName, title: body.prompt ?? undefined }), t('img.saved', { project: projectName }));
  // desktop only: the window's folder dialog picks where the copy goes; the engine never overwrites a file.
  const saveHere = async () => {
    const folder = await bridge.pickFolder(t('img.pickFolder'));
    if (!folder) return;
    const r = await act(call('images.export', { path: body.path, folder, title: body.prompt ?? undefined }));
    if (r) notifyOk(t('img.savedHere', { name: r.name }));
  };
  const copy = async () => {
    try { await navigator.clipboard.write([new globalThis.ClipboardItem({ 'image/png': await pngBlob(imgRef.current) })]); notifyOk(t('img.copied')); } catch { notifyError(t('img.copyFailed')); }
  };
  const ask = async () => {
    if (!text.trim() || busy) return;
    setBusy(true); setFailed(null);
    try {
      const img = imgRef.current;
      const images = [body.path];
      let where = t('img.whole');
      if (zone) {
        const marked = await call('images.mark', { dataUrl: markedCopy(img, zone) });
        images.push(marked.path);
        where = t('img.zone', zonePercent(zone, nat));
      }
      await call('sessions.send', { id: sessionId, text: t('img.editText', { where, change: text.trim() }), images });
      onClose();
    } catch (error) { setFailed(errorText(error)); } finally { setBusy(false); }
  };

  const canPan = size.w > room.w + 1 || size.h > room.h + 1;
  const mode = editable && (view.z <= 1 || !canPan) ? 'mark' : canPan ? 'pan' : 'none';
  // with a touch keyboard, focusing the text box at once would cover the picture the person opened to look at
  const narrow = Boolean(bridge.mobile) || Boolean(window.matchMedia?.('(pointer: coarse)').matches);
  const hint = !editable ? null : zone ? t('img.zoneHint') : canPan ? t('img.hintPan') : t('img.markHint');
  return (
    <DialogPrimitive.Root open onOpenChange={(o) => !o && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content className="iw" data-testid="image-editor" onKeyDown={windowKeys} onEscapeKeyDown={escape} onOpenAutoFocus={(e) => { if (editable) { e.preventDefault(); (narrow ? e.currentTarget : inputRef.current)?.focus(); } }} aria-describedby={undefined}>
          <div className="iw-bar app-titlebar">
            <DialogPrimitive.Title className="iw-name" title={body.prompt ?? undefined}>{baseName(body.path) || t('img.title')}</DialogPrimitive.Title>
            <span className="iw-sp" />
            <button type="button" className="iw-btn ic" onClick={() => zoomTo(zoomOut)} disabled={view.z <= MIN_ZOOM} aria-label={t('img.zoomOut')} title={t('img.zoomOut')} data-testid="image-zoom-out"><Minus /></button>
            <span className="iw-level" role="status" aria-label={t('img.zoomLevel', { pct: zoomLabel(view.z) })}>{zoomLabel(view.z)}</span>
            <button type="button" className="iw-btn ic" onClick={() => zoomTo(zoomIn)} disabled={view.z >= MAX_ZOOM} aria-label={t('img.zoomIn')} title={t('img.zoomIn')} data-testid="image-zoom-in"><Plus /></button>
            <button type="button" className="iw-btn" onClick={fitAgain} aria-label={t('img.fit')} title={t('img.fit')} data-testid="image-fit"><Maximize2 /><span className="tx">{t('img.fit')}</span></button>
            <span className="iw-div" />
            {bridge.desktop ? <button type="button" className="iw-btn" onClick={saveHere} aria-label={t('img.saveHere')} title={t('img.saveHere')} data-testid="image-save-pc"><Download /><span className="tx">{t('img.saveHere')}</span></button> : null}
            {projectName ? <button type="button" className="iw-btn" onClick={save} aria-label={t('img.save')} title={t('img.save')} data-testid="image-save"><FolderDown /><span className="tx">{t('img.save')}</span></button> : null}
            {canCopyImage() ? <button type="button" className="iw-btn ic" onClick={copy} aria-label={t('img.copy')} title={t('img.copy')} data-testid="image-copy"><Copy /></button> : null}
            <DialogPrimitive.Close className="iw-btn ic" aria-label={t('img.close')} title={t('img.close')} data-testid="image-close"><X /></DialogPrimitive.Close>
          </div>
          <div ref={stageNode} className="iw-stage" data-mode={mode} data-panning={panning} tabIndex={0} role="group" aria-label={t('img.stage')} onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag} onKeyDown={stageKeys} data-testid="image-canvas">
            {hint ? <div className="iw-hint">{hint}</div> : null}
            <div ref={boxRef} className="iw-box" style={{ width: fit.w, height: fit.h, top: `calc(50% + ${shift}px)`, '--z': view.z, transform: `translate(calc(-50% + ${pan.x}px), calc(-50% + ${pan.y}px)) scale(${view.z})` }}>
              <img ref={imgRef} src={src} alt={body.prompt ?? ''} draggable={false} onLoad={(e) => setNat({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} className={cn(body.transparent && 'img-checker')} />
              {zone && nat.w ? <>
                <div className="iw-dim" style={{ clipPath: dimPath(zone, nat) }} />
                <div ref={zoneRef} className="iw-zone" style={zoneStyle(zone, nat)} data-low={zone.y / nat.h < 0.08} tabIndex={0} role="group" aria-label={t('img.zoneAria')} onKeyDown={zoneKeys}>
                  <span className="iw-tag">{t('img.zoneTag')}</span>
                  {HANDLES.map((h) => <i key={h} className="iw-hd" data-h={h} aria-hidden="true" />)}
                </div>
              </> : null}
            </div>
          </div>
          {editable ? (
            <div className="iw-comp">
              <div className="iw-row">
                <input ref={inputRef} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') ask(); }} placeholder={zone ? t('img.changeZonePh') : t('img.changePh')} aria-label={t('img.changePh')} maxLength={1000} disabled={busy} autoComplete="off" className="iw-input" data-testid="image-change" />
                <button type="button" className="iw-pill" onClick={ask} disabled={!text.trim() || busy} data-testid="image-ask">{busy ? <span className="iw-spin" aria-hidden="true" /> : zone ? <Crop /> : <Send />}{t('img.ask')}</button>
              </div>
              <div className="iw-row2">
                {zone ? <button type="button" className="iw-pill sec" onClick={clearZone} disabled={busy}><Trash2 />{t('img.clearZone')}</button>
                  : <button ref={markRef} type="button" className="iw-pill sec" onClick={markWithKeyboard} disabled={busy || !nat.w}><Crosshair />{t('img.markZone')}</button>}
                <span className="iw-status" role="status" aria-live="polite" data-tone={failed ? 'err' : undefined}>
                  {busy ? <><span className="iw-spin" aria-hidden="true" />{t('img.sending')}</> : null}
                  {failed ? <span role="alert" data-testid="image-error">{t('img.askFailed', { error: failed })}</span> : null}
                  {failed && !busy ? <button type="button" className="iw-pill sec" onClick={ask} style={{ height: 24 }}>{t('img.retry')}</button> : null}
                </span>
              </div>
            </div>
          ) : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
