// the Pizarra: an Excalidraw canvas per project to draw, write and point at things, and a panel on the right for
// attachments (photos, videos, documents) with a note each. Everything is saved in <project>/pizarra as it changes, and
// the assistant reads it (PIZARRA.md and the drawing as a picture) when it plans the project's work.
// The PC app draws the mock-up's layout (docked panel, project picker and canvas menu in the bar); the phone and a
// computer's browser linked with an Orb keep the floating panel.
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { notifyError } from '@/lib/notify.js';
import { failureOnce } from '@/lib/failure-once.js';
import { Presentation, Paperclip, Keyboard, FolderOpen, Trash2, FileText, Film, Music, PanelRightClose, PanelRightOpen, Check, CloudUpload, FolderX, Download, Maximize, Eraser, Image as ImageIcon, X, Lock, Library, Frame, Globe, Pointer, PaintBucket } from 'lucide-react';
import { PageHeader, PageBody } from '@/components/page.jsx';
import { ProjectPicker } from '@/components/project-actions.jsx';
import { ProjectIcon } from '@/components/project-icon.jsx';
import { ChatPanel } from '@/components/chat-panel.jsx';
import { WbToolbar, CanvasNote } from '@/components/wb-controls.jsx';
import { NotificationBell } from '@/components/notification-center.jsx';
import { BarPause } from '@/components/conversation/bar.jsx';
import { Button } from '@/components/ui/button.jsx';
import { Badge, Empty, Input, Spinner } from '@/components/ui/basic.jsx';
import { BubbleTip, DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from '@/components/ui/overlay.jsx';
import { IconButton, MoreButton } from '@/components/ui/primitives.jsx';
import { confirm } from '@/components/dialogs.jsx';
import { useStore, call, act, bridge, isDark, fullPc } from '@/lib/store.js';
import { cn } from '@/lib/utils.js';
import { useT } from '@/lib/i18n.js';

if (typeof window !== 'undefined') window.EXCALIDRAW_ASSET_PATH = new URL('./excalidraw/', document.baseURI).href;
const Board = lazy(() => import('@/components/excalidraw-board.jsx'));

const size = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const ICON = { video: Film, audio: Music, file: FileText };
const NONE = '__none';

// Follows the app's day / night while the Pizarra is open.
function useDark() {
  const [dark, setDark] = useState(isDark);
  useEffect(() => { const obs = new MutationObserver(() => setDark(isDark())); obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] }); return () => obs.disconnect(); }, []);
  return dark;
}

// Whether the attachments panel is open (remembered on this PC).
function usePanel() {
  const [panel, setPanel] = useState(() => { try { return localStorage.getItem('orb.wb.panel') !== '0'; } catch { return true; } });
  useEffect(() => { try { localStorage.setItem('orb.wb.panel', panel ? '1' : '0'); } catch { /* storage unavailable */ } }, [panel]);
  return [panel, setPanel];
}

// Everything the Pizarra of one project does (load, save as it changes, attachments), whatever layout draws it.
function useBoard(project) {
  const t = useT();
  const [data, setData] = useState(null);
  const [attachments, setAttachments] = useState([]);
  const [saving, setSaving] = useState('saved'); // saved | pending | saving
  const [dropping, setDropping] = useState(false);
  const [canvasNote, setNoteText] = useState('');
  const [noteState, setNoteState] = useState('saved'); // saved | pending | saving
  // Saving is retried on every change: its failure is told once, until a save works again.
  const [drawingFailure] = useState(() => failureOnce(notifyError));
  const [noteFailure] = useState(() => failureOnce(notifyError));
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Set while the drawing differs from what is on disk: only then does leaving the screen save.
  const dirty = useRef(false);
  const latest = useRef(null); const savedFiles = useRef(new Set()); const timers = useRef({}); const lastPng = useRef(0);
  useEffect(() => {
    if (!project) return undefined;
    let alive = true;
    setLoadFailed(false);
    call('whiteboard.load', { project }).then((d) => { if (!alive) return; savedFiles.current = new Set(Object.keys(d.files ?? {})); setAttachments(d.attachments ?? []); setNoteText(d.note ?? ''); setData(d); })
      // A failed load must never hand the canvas an empty scene: it would be saved over the real drawing.
      .catch((e) => { if (alive) { notifyError(e); setLoadFailed(true); } });
    return () => { alive = false; };
  }, [project, attempt]);
  const retryLoad = useCallback(() => setAttempt((n) => n + 1), []);

  // Saved a moment after each change; its picture (for the assistant) at most every 8 s, and always when leaving.
  const save = useCallback(async ({ withPng = false } = {}) => {
    const cur = latest.current; if (!cur || !project) return;
    const { elements, appState, files } = cur;
    const fresh = Object.fromEntries(Object.entries(files ?? {}).filter(([id]) => !savedFiles.current.has(id)).map(([id, f]) => [id, { mimeType: f.mimeType, dataURL: f.dataURL }]));
    let png;
    if (withPng || Date.now() - lastPng.current > 8000) {
      try { const { drawingPng } = await import('@/components/excalidraw-board.jsx'); png = await drawingPng(elements, appState, files); lastPng.current = Date.now(); } catch { png = undefined; }
    }
    setSaving('saving');
    try {
      await call('whiteboard.save', { project, elements, appState: { viewBackgroundColor: appState.viewBackgroundColor, gridSize: appState.gridSize, gridModeEnabled: appState.gridModeEnabled }, files: fresh, png });
      for (const id of Object.keys(fresh)) savedFiles.current.add(id);
      drawingFailure.ok();
      if (latest.current?.version === cur.version) { dirty.current = false; setSaving('saved'); } else setSaving('pending');
    } catch (e) { setSaving('pending'); drawingFailure.fail(e); }
  }, [project, drawingFailure]);
  const onChange = useCallback((elements, appState, files) => {
    const prev = latest.current;
    latest.current = { elements, appState, files };
    // Excalidraw also calls on pointer moves and selections: only a real change of the drawing (or a new picture) saves.
    const version = elements.reduce((s, e) => s + e.version, 0);
    if (prev && prev.version === version && Object.keys(files ?? {}).length === Object.keys(prev.files ?? {}).length) { latest.current.version = version; return; }
    latest.current.version = version;
    if (!prev) return; // the first call is the loaded drawing itself
    dirty.current = true; setSaving('pending');
    clearTimeout(timers.current.save); timers.current.save = setTimeout(() => save(), 1200);
  }, [save]);
  useEffect(() => () => { clearTimeout(timers.current.save); if (latest.current && dirty.current) save({ withPng: true }); }, [save]);

  // The general note of the canvas: saved a moment after the last key, and when leaving.
  const pendingNote = useRef(null);
  const flushNote = useCallback(async () => {
    clearTimeout(timers.current.note);
    const value = pendingNote.current; if (value == null || !project) return;
    pendingNote.current = null; setNoteState('saving');
    try { await call('whiteboard.canvasNote', { project, note: value }); noteFailure.ok(); setNoteState(pendingNote.current == null ? 'saved' : 'pending'); }
    catch (e) { pendingNote.current ??= value; setNoteState('pending'); noteFailure.fail(e); }
  }, [project, noteFailure]);
  const editNote = (value) => { setNoteText(value); pendingNote.current = value; setNoteState('pending'); clearTimeout(timers.current.note); timers.current.note = setTimeout(flushNote, 1200); };
  useEffect(() => () => { flushNote(); }, [flushNote]);

  const attach = async (paths) => {
    const list = (paths ?? []).filter(Boolean); if (!list.length) return;
    const r = await act(call('whiteboard.attach', { project, paths: list }), t('wb.attached', { n: list.length }));
    if (r) setAttachments(r);
  };
  const pick = async () => attach(await bridge.pickFiles?.(t('sys.dialog.pickFiles')));
  const note = async (file, value) => { if ((await act(call('whiteboard.note', { project, file, note: value }))) === undefined) return; setAttachments((a) => a.map((x) => (x.name === file ? { ...x, note: value } : x))); };
  const remove = async (file) => {
    if (!(await confirm(t('wb.removeTitle'), t('wb.removeBody', { name: file }), { ok: t('wb.remove'), danger: true }))) return;
    const r = await act(call('whiteboard.remove', { project, file })); if (r) setAttachments(r);
  };
  const openFolder = async () => { const dir = await act(call('whiteboard.folder', { project })); if (dir) act(bridge.openPath(dir)); };

  // Files dropped on the panel (from the Explorer) are attached; on the canvas, Excalidraw places pictures itself.
  // Their real paths (a promise).
  const drop = (e) => { e.preventDefault(); setDropping(false); Promise.all([...(e.dataTransfer?.files ?? [])].map((f) => bridge.pathForFile?.(f))).then(attach); };
  return { data, loadFailed, retryLoad, attachments, saving: saving === 'saved' && noteState === 'saved' ? 'saved' : saving === 'saved' ? noteState : saving, canvasNote, editNote, dropping, setDropping, onChange, attach, pick, note, remove, openFolder, drop };
}

// The Pizarra of the project in use: changing project (here or anywhere) changes the Pizarra.
// Shown instead of the canvas while it loads, or when the load failed (with a retry).
function BoardWait({ failed, retry }) {
  const t = useT();
  if (!failed) return <div className="grid h-full place-items-center"><Spinner /></div>;
  return (
    <div className="grid h-full place-items-center" data-testid="whiteboard-load-failed">
      <div className="flex flex-col items-center gap-3">
        <p role="alert" className="text-muted-foreground text-control">{t('app.loadFailed')}</p>
        <Button size="sm" variant="outline" onClick={retry} data-testid="whiteboard-retry">{t('app.retry')}</Button>
      </div>
    </div>
  );
}

export function WhiteboardView() {
  const t = useT();
  const app = useStore((s) => s.app);
  const projects = useStore((s) => s.projects);
  const project = projects.find((p) => p.name === app.activeProject?.name) ?? null;
  if (fullPc()) return <WhiteboardPc key={project?.name ?? NONE} project={project?.name ?? null} />;
  return (
    <>
      <PageHeader icon={<Presentation className="text-primary-text size-5" />} title={t('wb.title')} meta={project ? t('wb.meta', { project: project.name, assistant: app.config.assistantName }) : t('wb.metaNone')}>
        <ProjectPicker />
      </PageHeader>
      {project ? <Whiteboard key={project.name} project={project.name} /> : <Empty icon={Presentation} title={t('wb.pickTitle')} className="m-auto">{t('wb.pickBody')}</Empty>}
    </>
  );
}

// ---- the PC app: the mock-up's layout
const setActive = (name) => act(call('projects.setActive', { name }));

function WhiteboardPc({ project }) {
  const t = useT();
  const dark = useDark();
  const projects = useStore((s) => s.projects);
  const lang = useStore((s) => s.app.config.language);
  const assistant = useStore((s) => s.app.config.assistantName);
  const [panel, setPanel] = usePanel();
  const b = useBoard(project);
  const api = useRef(null);
  const [tool, setTool] = useState('selection');
  // The canvas menu is Excalidraw's own: its export dialog, its fit to content and its reset.
  const exportDrawing = () => api.current?.updateScene({ appState: { openDialog: { name: 'imageExport' } } });
  const fit = () => { const els = api.current?.getSceneElements() ?? []; if (els.length) api.current.scrollToContent(els, { fitToContent: true, animate: true }); };
  const clear = async () => { if (await confirm(t('wb.clear.title'), t('wb.clear.body'), { ok: t('wb.clear.ok'), danger: true })) api.current?.resetScene(); };
  // What the toolbar no longer draws (lock, library, the extra tools, the background) is reached from the same menu.
  const toggleLock = () => { const a = api.current; const tool = a?.getAppState().activeTool; if (tool) a.setActiveTool({ type: tool.type, locked: !tool.locked }); };
  const shortcuts = () => api.current?.updateScene({ appState: { openDialog: { name: 'help' } } });
  const library = () => api.current?.toggleSidebar({ name: 'default', tab: 'library' });
  const useTool = (type) => () => api.current?.setActiveTool({ type });
  const BACKGROUNDS = ['#ffffff', '#f8f9fa', '#f5faff', '#fffce8', '#fdf8f6'];
  const nextBackground = () => { const a = api.current; if (!a) return; const now = a.getAppState().viewBackgroundColor; a.updateScene({ appState: { viewBackgroundColor: BACKGROUNDS[(BACKGROUNDS.indexOf(now) + 1) % BACKGROUNDS.length] } }); };
  const ready = Boolean(project && b.data);
  const pj = (p) => <ProjectIcon name={p} small />;
  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <PageHeader title={t('wb.title')}
          meta={project ? <span className="inline-flex items-center gap-1.5">{pj(project)}{project}<span aria-hidden="true">·</span>{t('wb.saveHint')}</span> : t('wb.metaNone')}>
          {project ? <BubbleTip title={t('wb.attachments')} text={t('wb.togglePanel')}><IconButton label={t('wb.attachments')} active={panel} onClick={() => setPanel(!panel)} data-testid={panel ? 'whiteboard-toggle-panel' : 'whiteboard-show-panel'}><Paperclip /></IconButton></BubbleTip> : null}
          <BarPause />
          <NotificationBell />
          <DropdownMenu modal={false}>
            <BubbleTip title={t('wb.canvasMenu')}><DropdownMenuTrigger asChild><MoreButton label={t('wb.canvasMenu')} data-testid="whiteboard-more" /></DropdownMenuTrigger></BubbleTip>
            <DropdownMenuContent align="end" className="w-[230px]">
              {/* the mock-up's header names the project but has no picker: switching lives here */}
              <DropdownMenuLabel data-testid="project-picker">{t('wb.project')}</DropdownMenuLabel>
              {projects.map((p) => <DropdownMenuItem key={p.name} onSelect={() => setActive(p.name)}>{pj(p.name)}<span className="flex-1 truncate">{p.name}</span>{p.name === project ? <Check className="text-primary-text!" /> : null}</DropdownMenuItem>)}
              <DropdownMenuItem onSelect={() => setActive('')}><FolderX /><span className="flex-1 truncate">{t('nav.loose')}</span>{project ? null : <Check className="text-primary-text!" />}</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={!project} onSelect={b.openFolder} data-testid="whiteboard-menu-folder"><FolderOpen />{t('wb.openFolder')}</DropdownMenuItem>
              <DropdownMenuItem disabled={!ready} onSelect={exportDrawing} data-testid="whiteboard-menu-export"><Download />{t('wb.export')}</DropdownMenuItem>
              <DropdownMenuItem disabled={!ready} onSelect={fit} data-testid="whiteboard-menu-fit"><Maximize />{t('wb.fit')}</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={!ready} onSelect={toggleLock} data-testid="whiteboard-menu-lock"><Lock />{t('wb.lock')}</DropdownMenuItem>
              <DropdownMenuItem disabled={!ready} onSelect={library} data-testid="whiteboard-menu-library"><Library />{t('wb.library')}</DropdownMenuItem>
              <DropdownMenuItem disabled={!ready} onSelect={useTool('frame')} data-testid="whiteboard-menu-frame"><Frame />{t('wb.toolFrame')}</DropdownMenuItem>
              <DropdownMenuItem disabled={!ready} onSelect={useTool('embeddable')} data-testid="whiteboard-menu-embed"><Globe />{t('wb.toolEmbed')}</DropdownMenuItem>
              <DropdownMenuItem disabled={!ready} onSelect={useTool('laser')} data-testid="whiteboard-menu-laser"><Pointer />{t('wb.toolLaser')}</DropdownMenuItem>
              <DropdownMenuItem disabled={!ready} onSelect={shortcuts} data-testid="whiteboard-menu-shortcuts"><Keyboard />{t('wb.shortcuts')}</DropdownMenuItem>
              <DropdownMenuItem disabled={!ready} onSelect={nextBackground} data-testid="whiteboard-menu-background"><PaintBucket />{t('wb.background')}</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" disabled={!ready} onSelect={clear} data-testid="whiteboard-menu-clear"><Eraser />{t('wb.clear')}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </PageHeader>
        {project ? (
          <PageBody className="relative flex overflow-hidden p-0 [scrollbar-gutter:auto]" data-testid="whiteboard">
            <div className="wb-canvas wb-pc relative min-w-0 flex-1" data-testid="whiteboard-canvas">
              {b.data ? (
                <Suspense fallback={<div className="grid h-full place-items-center"><Spinner /></div>}>
                  <Board initial={b.data} dark={dark} lang={lang} onChange={b.onChange} onTool={setTool} onApi={(a) => { api.current = a ?? null; }} />
                </Suspense>
              ) : <BoardWait failed={b.loadFailed} retry={b.retryLoad} />}
              {b.data ? <WbToolbar api={api} tool={tool} /> : null}
              <div className="absolute right-3.5 bottom-3.5 z-10 flex items-center gap-1.5">
                <span className="pointer-events-none" data-testid="whiteboard-status">
                  {b.saving === 'saved' ? <Badge variant="success"><Check />{t('wb.saved')}</Badge> : <Badge variant="secondary"><CloudUpload />{t('wb.saving')}</Badge>}
                </span>
                {b.data ? <CanvasNote value={b.canvasNote} onChange={b.editNote} assistant={assistant} /> : null}
              </div>
            </div>
          </PageBody>
        ) : <Empty icon={Presentation} title={t('wb.pickTitle')} className="m-auto">{t('wb.pickBody')}</Empty>}
      </div>
      <ChatPanel open={Boolean(project) && panel} tab="att" onTab={() => {}} onClose={() => setPanel(false)} widthKey="orb.anchoPizarra" defaultWidth={360}
        tabs={[{ value: 'att', icon: Paperclip, label: t('wb.attachments'), testid: 'whiteboard-tab' }]} label={t('wb.attachments')} closeLabel={t('wb.hidePanel')} closeTestId="whiteboard-hide-panel">
        <div className={cn('grid gap-3 rounded-card', b.dropping && 'ring-ring ring-2 ring-offset-4')} onDragOver={(e) => { e.preventDefault(); b.setDropping(true); }} onDragLeave={() => b.setDropping(false)} onDrop={b.drop} data-testid="whiteboard-panel">
          <Button className="w-full" onClick={b.pick} disabled={!bridge.pickFiles} data-testid="whiteboard-attach"><Paperclip />{t('wb.attach')}</Button>
          <div className="border-border text-muted-foreground rounded-card border border-dashed p-3.5 text-center text-caption">{t('wb.attachHint')}</div>
          {b.attachments.length ? (
            <div>
              {b.attachments.map((a) => {
                const Icon = ICON[a.kind] ?? (a.thumb ? ImageIcon : FileText);
                return (
                  <div key={a.name} className="border-border flex items-start gap-2.5 border-t py-2.5 first:border-t-0" data-testid="whiteboard-item">
                    {a.thumb ? <img src={a.thumb} alt="" className="border-border size-10 shrink-0 rounded-ctl border object-cover" /> : <span className="bg-secondary text-muted-foreground grid size-10 shrink-0 place-items-center rounded-ctl"><Icon className="size-4" /></span>}
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <b className="truncate text-control font-medium">{a.name}</b>
                      <span className="text-muted-foreground text-caption">{size(a.size)}</span>
                      <Input defaultValue={a.note} maxLength={2000} placeholder={t('wb.noteShort', { assistant })} aria-label={t('wb.noteFor', { assistant, name: a.name })} onBlur={(e) => { if (e.target.value !== a.note) b.note(a.name, e.target.value); }}
                        className="h-(--ctl-sm) text-caption" />
                    </div>
                    <BubbleTip title={t('wb.remove')}><IconButton small label={t('wb.remove')} onClick={() => b.remove(a.name)} data-testid="whiteboard-remove"><X /></IconButton></BubbleTip>
                  </div>
                );
              })}
            </div>
          ) : <Empty icon={Paperclip} title={t('wb.noAttTitle')} className="px-2 py-6">{t('wb.noAttBody', { assistant })}</Empty>}
          <div className="flex justify-end"><Button variant="outline" onClick={b.openFolder} data-testid="whiteboard-open-folder"><FolderOpen />{t('wb.openFolder')}</Button></div>
        </div>
      </ChatPanel>
    </div>
  );
}

// ---- the phone and a linked browser: the floating panel
function Whiteboard({ project }) {
  const t = useT();
  const dark = useDark();
  const lang = useStore((s) => s.app.config.language);
  const assistant = useStore((s) => s.app.config.assistantName);
  const [panel, setPanel] = usePanel();
  const { data, loadFailed, retryLoad, attachments, saving, dropping, setDropping, onChange, pick, note, remove, openFolder, drop } = useBoard(project);

  return (
    <PageBody className="relative flex overflow-hidden p-0 [scrollbar-gutter:auto]" data-testid="whiteboard">
      <div className="wb-canvas relative min-w-0 flex-1" data-testid="whiteboard-canvas">
        {data ? (
          <Suspense fallback={<div className="grid h-full place-items-center"><Spinner /></div>}>
            <Board initial={data} dark={dark} lang={lang} onChange={onChange} />
          </Suspense>
        ) : <BoardWait failed={loadFailed} retry={retryLoad} />}
        <div className="wb-status pointer-events-none absolute bottom-4 left-1/2 z-10 -translate-x-1/2 flex items-center gap-1.5 rounded-full px-2.5 py-1 text-micro" data-testid="whiteboard-status">
          {saving === 'saved' ? <><Check className="size-3.5" />{t('wb.saved')}</> : <><CloudUpload className="size-3.5" />{t('wb.saving')}</>}
        </div>
      </div>
      {panel ? (
        // Floating over the canvas (as Excalidraw's own sidebar does), so the canvas keeps the whole width: below 730 px
        // Excalidraw switches to its phone tools.
        <aside className={cn('wb-panel absolute top-16 right-3 bottom-16 z-20 flex w-72 max-w-[calc(100%-1.5rem)] flex-col overflow-hidden rounded-2xl border', dropping && 'ring-ring ring-2 ring-inset')} onDragOver={(e) => { e.preventDefault(); setDropping(true); }} onDragLeave={() => setDropping(false)} onDrop={drop} data-testid="whiteboard-panel">
          <div className="flex items-center gap-2 border-b px-3 py-2.5">
            <Paperclip className="text-primary-text size-4" /><span className="flex-1 text-control font-semibold">{t('wb.attachments')}</span>
            <BubbleTip title={t('wb.hidePanel')}><Button size="icon-xs" variant="ghost" onClick={() => setPanel(false)} aria-label={t('wb.hidePanel')}><PanelRightClose /></Button></BubbleTip>
          </div>
          <div className="grid gap-2 border-b p-3">
            <Button size="sm" variant="outline" onClick={pick} disabled={!bridge.pickFiles} data-testid="whiteboard-attach"><Paperclip />{t('wb.attach')}</Button>
            <p className="text-muted-foreground text-micro leading-snug">{bridge.mobile ? t('wb.attachPcOnly') : t('wb.attachHint')}</p>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {attachments.length ? attachments.map((a) => {
              const Icon = ICON[a.kind] ?? FileText;
              return (
                <div key={a.name} className="wb-item mb-2 grid gap-1.5 rounded-xl border p-2" data-testid="whiteboard-item">
                  <div className="flex items-center gap-2">
                    {a.thumb ? <img src={a.thumb} alt="" className="size-10 shrink-0 rounded-md border object-cover" /> : <span className="bg-muted grid size-10 shrink-0 place-items-center rounded-md"><Icon className="text-muted-foreground size-4" /></span>}
                    <div className="min-w-0 flex-1"><div className="truncate text-caption font-medium">{a.name}</div><div className="text-muted-foreground text-micro">{size(a.size)}</div></div>
                    {bridge.mobile ? null : <BubbleTip title={t('wb.remove')}><Button size="icon-xs" variant="ghost" onClick={() => remove(a.name)} aria-label={t('wb.remove')}><Trash2 /></Button></BubbleTip>}
                  </div>
                  <textarea defaultValue={a.note} rows={2} maxLength={2000} placeholder={t('wb.notePh', { assistant })} onBlur={(e) => { if (e.target.value !== a.note) note(a.name, e.target.value); }}
                    className="border-input bg-background/70 placeholder:text-muted-foreground focus-visible:ring-ring/40 w-full resize-y rounded-lg border px-2 py-1 text-caption outline-none focus-visible:ring-2" />
                </div>
              );
            }) : <p className="text-muted-foreground px-2 py-6 text-center text-caption leading-relaxed">{t('wb.noAttachments', { assistant })}</p>}
          </div>
          <div className="grid gap-1.5 border-t p-3">
            {/* Orb reads the Pizarra by itself (and hears when it changes): no button to ask it. */}
            {bridge.mobile ? null : <Button size="sm" variant="ghost" onClick={openFolder}><FolderOpen />{t('wb.openFolder')}</Button>}
          </div>
        </aside>
      ) : (
        <BubbleTip title={t('wb.showPanel')} side="left"><Button size="icon-sm" variant="outline" className="absolute top-16 right-3 z-20" onClick={() => setPanel(true)} aria-label={t('wb.showPanel')} data-testid="whiteboard-show-panel"><PanelRightOpen /></Button></BubbleTip>
      )}
    </PageBody>
  );
}
