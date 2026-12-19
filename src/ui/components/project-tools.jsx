// God mode: the project in an editor («Abrir en»: Cursor, VS Code, Windsurf, Zed, JetBrains or the File Explorer) and the project's actions
// (commands of the user's own, such as «npm test», run in a terminal window from the bar or with their shortcut, with an
// optional preview of a page of this PC).
import { useEffect, useState } from 'react';
import { ChevronDown, ExternalLink, FolderOpen, Play, Plus, Pencil, Trash2, Zap, Code2, MousePointer2, SquareTerminal } from 'lucide-react';
import { notifyInfo } from '@/lib/notify.js';
import { Button } from './ui/button.jsx';
import { Input, Textarea, Field } from './ui/basic.jsx';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuLabel, Switch } from './ui/overlay.jsx';
import { form, confirm } from './dialogs.jsx';
import { COMMANDS } from '../../shared/keybindings.mjs';
import { useStore, call, act, bridge, openTerminal } from '@/lib/store.js';
import { useT, t as tNow } from '@/lib/i18n.js';

// The order the main button picks from (the first one installed); the menu lists the installed ones in it.
const EDITOR_ORDER = ['cursor', 'vscode', 'windsurf', 'zed', 'jetbrains'];
// The editors installed on this PC (asked once).
let editorsAsked = null;
function useEditors() {
  const [editors, setEditors] = useState(null);
  useEffect(() => { if (!bridge.editors) return; (editorsAsked ??= bridge.editors().catch(() => ({}))).then(setEditors); }, []);
  return editors ?? {};
}

// labelClassName hides the words on a narrow bar (God mode's): the button keeps its icon, its name and a tooltip.
export function OpenInMenu({ project, labelClassName }) {
  const t = useT();
  const editors = useEditors();
  if (!project?.path || !bridge.openIn) return null;
  const open = (which) => act(bridge.openIn(which, project.path));
  const first = EDITOR_ORDER.find((w) => editors[w]) ?? 'explorer';
  const ICON = { cursor: MousePointer2, vscode: Code2, windsurf: Code2, zed: Code2, jetbrains: Code2, explorer: FolderOpen };
  // «Explorador de archivos» is Windows' name; elsewhere the system's file manager.
  const LABEL = { cursor: 'Cursor', vscode: 'VS Code', windsurf: 'Windsurf', zed: 'Zed', jetbrains: 'JetBrains', explorer: t(!window.orb?.platform || window.orb.platform === 'win32' ? 'tools.explorer' : 'tools.files') };
  const Main = ICON[first];
  return (
    <div className="flex items-center" data-testid="open-in">
      <Button variant="outline" size="sm" className="rounded-r-none" onClick={() => open(first)} aria-label={t('tools.openIn', { app: LABEL[first] })} title={labelClassName ? t('tools.openIn', { app: LABEL[first] }) : undefined} data-testid="open-in-main"><Main /><span className={labelClassName}>{t('tools.openIn', { app: LABEL[first] })}</span></Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="outline" size="sm" className="rounded-l-none border-l-0 px-1.5" aria-label={t('tools.openWith')} data-testid="open-in-menu"><ChevronDown /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          {[...EDITOR_ORDER, 'explorer'].filter((w) => w === 'explorer' || editors[w]).map((w) => { const I = ICON[w]; return <DropdownMenuItem key={w} onSelect={() => open(w)}><I />{LABEL[w]}</DropdownMenuItem>; })}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

// The same places as lines of someone else's menu (the «⋯» of a task's changed file): the project's folder in each installed
// editor and in the file manager.
export function OpenInItems({ project }) {
  const t = useT();
  const editors = useEditors();
  if (!project?.path || !bridge.openIn) return null;
  const NAME = { cursor: 'Cursor', vscode: 'VS Code', windsurf: 'Windsurf', zed: 'Zed', jetbrains: 'JetBrains', explorer: t(!window.orb?.platform || window.orb.platform === 'win32' ? 'tools.explorer' : 'tools.files') };
  return (<>
    <DropdownMenuLabel>{t('tools.openFolderIn')}</DropdownMenuLabel>
    {[...EDITOR_ORDER, 'explorer'].filter((w) => w === 'explorer' || editors[w]).map((w) => <DropdownMenuItem key={w} onSelect={() => act(bridge.openIn(w, project.path))} data-testid={`open-folder-${w}`}>{w === 'explorer' ? <FolderOpen /> : <Code2 />}{NAME[w]}</DropdownMenuItem>)}
  </>);
}

// «Abrir en el editor» of one file (and its line): the first installed editor, the same one OpenInMenu's main button uses.
// Nothing when no editor is installed (the file manager cannot open a file at a line).
export function OpenFileButton({ project, file, line }) {
  const t = useT();
  const editors = useEditors();
  const first = EDITOR_ORDER.find((w) => editors[w]);
  if (!project?.path || !bridge.openFileIn || !first || !file) return null;
  const NAME = { cursor: 'Cursor', vscode: 'VS Code', windsurf: 'Windsurf', zed: 'Zed', jetbrains: 'JetBrains' };
  const label = t('tools.openFileIn', { app: NAME[first] });
  return <Button size="xs" variant="ghost" onClick={() => act(bridge.openFileIn(first, project.path, file, line))} aria-label={label} title={label} data-testid="open-file-in"><ExternalLink />{t('tools.openIn', { app: NAME[first] })}</Button>;
}

// «Abrir en…» of the projects' list and page: one menu with the editors installed, the file manager and a terminal.
// `page`: the header's button (with its icon, VS Code first); otherwise the row's compact one.
export function ProjectOpenMenu({ project, page = false }) {
  const t = useT();
  const editors = useEditors();
  if (!project?.path || !bridge.openIn) return null;
  const order = page ? ['vscode', 'cursor', 'windsurf', 'zed', 'jetbrains'] : EDITOR_ORDER;
  const ICON = { cursor: MousePointer2, vscode: Code2, windsurf: Code2, zed: Code2, jetbrains: Code2, explorer: FolderOpen, terminal: SquareTerminal };
  const LABEL = { cursor: 'Cursor', vscode: 'VS Code', windsurf: 'Windsurf', zed: 'Zed', jetbrains: 'JetBrains', explorer: t(!window.orb?.platform || window.orb.platform === 'win32' ? 'tools.explorer' : 'tools.files'), terminal: 'Terminal' };
  const ids = [...order.filter((w) => editors[w]), 'explorer', ...(bridge.openTerminal ? ['terminal'] : [])];
  const open = (which) => (which === 'terminal' ? openTerminal(project.path) : act(bridge.openIn(which, project.path)));
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size={page ? 'default' : 'xs'} aria-label={t('projects.openIn')} data-testid="project-open-in">
          {page ? <ExternalLink /> : null}{page ? t('projects.openInShort') : t('projects.openIn')}<ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52" data-testid="project-open-in-list">
        {ids.map((w) => { const I = ICON[w]; return <DropdownMenuItem key={w} onSelect={() => open(w)}><I />{LABEL[w]}</DropdownMenuItem>; })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ---- actions
function runProjectAction(project, action) {
  if (!bridge.runAction || !project?.path) return undefined;
  return act(bridge.runAction({ dir: project.path, command: action.command, preview: action.preview, openPreview: action.openPreview }), tNow('tools.actionRunning', { name: action.name }));
}

// «Ctrl+Shift+T» from a key press (null for a key that cannot be one: a lone modifier, or a plain letter).
function shortcutOf(e) {
  const key = /^F\d{1,2}$/.test(e.key) ? e.key : /^[a-z0-9]$/i.test(e.key) ? e.key.toUpperCase() : e.code?.startsWith('Digit') ? e.code.slice(5) : e.code?.startsWith('Key') ? e.code.slice(3) : null;
  if (!key) return null;
  const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Meta'].filter(Boolean);
  // Shift alone only types a capital letter: it must never be an action's key.
  if (!/^F\d/.test(key) && !(e.ctrlKey || e.altKey || e.metaKey)) return null;
  return [...mods, key].join('+');
}
// Shortcuts the app already uses: not for an action.
export const RESERVED = new Set([...COMMANDS.map((c) => c.key).filter(Boolean), 'Ctrl+J', 'Ctrl+C', 'Ctrl+V', 'Ctrl+X', 'Ctrl+A', 'Ctrl+Z', 'Ctrl+Y', 'Ctrl+R', 'Ctrl+W', 'Ctrl+Q', 'Ctrl+F', 'F5', 'F11', 'F12']);

function ShortcutInput({ value, onChange }) {
  const t = useT();
  return (
    <Input readOnly value={value ?? ''} placeholder={t('tools.pressShortcut')} data-testid="action-shortcut"
      onKeyDown={(e) => {
        if (e.key === 'Tab') return;
        e.preventDefault();
        if (e.key === 'Backspace' || e.key === 'Delete') { onChange(null); return; }
        const s = shortcutOf(e); if (!s) return;
        if (RESERVED.has(s)) { notifyInfo(t('tools.shortcutReserved', { shortcut: s })); return; }
        onChange(s);
      }} />
  );
}

function editAction(project, action = null) {
  return form(action ? tNow('tools.editAction') : tNow('tools.addAction'), {
    description: tNow('tools.actionHelp'),
    initial: { name: action?.name ?? '', shortcut: action?.shortcut ?? null, command: action?.command ?? '', preview: action?.preview ?? '', openPreview: action?.openPreview ?? false },
    body: (v, set) => (<>
      <Field label={tNow('tools.name')}><Input autoFocus value={v.name} maxLength={40} placeholder={tNow('tools.namePh')} onChange={(e) => set({ name: e.target.value })} data-testid="action-name" /></Field>
      <Field label={tNow('tools.shortcut')} hint={tNow('tools.shortcutHint')}><ShortcutInput value={v.shortcut} onChange={(shortcut) => set({ shortcut })} /></Field>
      <Field label={tNow('tools.command')}><Textarea rows={3} value={v.command} maxLength={2000} placeholder="npm test" className="font-mono text-control" onChange={(e) => set({ command: e.target.value })} data-testid="action-command" /></Field>
      <Field label={tNow('tools.preview')} hint={tNow('tools.previewHint')}><Input value={v.preview} placeholder="http://localhost:5173" onChange={(e) => set({ preview: e.target.value })} data-testid="action-preview" /></Field>
      <label className="bg-muted/50 flex cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-control">
        {tNow('tools.openPreview')}<Switch checked={v.openPreview} disabled={!v.preview.trim()} onCheckedChange={(openPreview) => set({ openPreview })} />
      </label>
    </>),
    ok: tNow('tools.saveAction'),
    onOk: (v) => call('actions.save', { project: project.name, action: { id: action?.id, name: v.name.trim(), shortcut: v.shortcut, command: v.command, preview: v.preview.trim() || null, openPreview: v.openPreview } })
  });
}

function useProjectActions(name) {
  const version = useStore((s) => s.version);
  const [actions, setActions] = useState([]);
  useEffect(() => { if (!name) { setActions([]); return undefined; } let alive = true; call('actions.list', { project: name }).then((l) => alive && setActions(l)).catch(() => alive && setActions([])); return () => { alive = false; }; }, [name, version]);
  return actions;
}

// onRun(action): where a click on an action goes (God mode's terminal); without it the action runs in a window of its own.
// The hover button of a line always offers that window.
export function ActionsMenu({ project, labelClassName, onRun }) {
  const t = useT();
  const actions = useProjectActions(project?.name);
  if (!project || !bridge.runAction) return null;
  const remove = async (a) => { if (await confirm(t('tools.removeAction'), t('tools.removeActionBody', { name: a.name }), { ok: t('tools.remove'), danger: true })) act(call('actions.remove', { project: project.name, id: a.id })); };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="outline" size="sm" aria-label={t('tools.actions')} title={labelClassName ? t('tools.actions') : undefined} data-testid="actions-menu"><Zap /><span className={labelClassName}>{t('tools.actions')}</span><ChevronDown className="opacity-60" /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        {actions.length ? <DropdownMenuLabel>{t('tools.actionsOf', { name: project.name })}</DropdownMenuLabel> : null}
        {actions.map((a) => (
          <DropdownMenuItem key={a.id} onSelect={() => (onRun ? onRun(a) : runProjectAction(project, a))} className="group/act" data-testid={`action-${a.id}`}
            onKeyDown={(e) => { if (e.key === 'F2') { e.preventDefault(); e.stopPropagation(); editAction(project, a); } else if (e.key === 'Delete') { e.preventDefault(); e.stopPropagation(); remove(a); } }}>
            <Play /><span className="min-w-0 flex-1 truncate">{a.name}</span>
            {a.shortcut ? <kbd className="text-muted-foreground rounded border px-1 text-micro group-hover/act:hidden group-data-[highlighted]/act:hidden">{a.shortcut}</kbd> : null}
            <span className="hidden items-center gap-0.5 group-hover/act:flex group-data-[highlighted]/act:flex">
              {onRun ? <button type="button" className="hover:bg-accent grid size-6 place-items-center rounded" aria-label={t('tools.runInWindow')} title={t('tools.runInWindow')} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); runProjectAction(project, a); }} data-testid={`action-window-${a.id}`}><ExternalLink className="size-3.5" /></button> : null}
              <button type="button" className="hover:bg-accent grid size-6 place-items-center rounded" aria-label={t('tools.editAction')} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); editAction(project, a); }}><Pencil className="size-3.5" /></button>
              <button type="button" className="hover:bg-accent text-destructive grid size-6 place-items-center rounded" aria-label={t('tools.removeAction')} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); remove(a); }}><Trash2 className="size-3.5" /></button>
            </span>
          </DropdownMenuItem>
        ))}
        {actions.length ? <DropdownMenuSeparator /> : <p className="text-muted-foreground px-2 py-1.5 text-xs leading-snug">{t('tools.noActions')}</p>}
        <DropdownMenuItem onSelect={() => editAction(project)} data-testid="action-add"><Plus />{t('tools.addAction')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// The shortcuts of a project's actions, anywhere in the window (God mode's project, or the working folder elsewhere).
export function ActionShortcuts({ project }) {
  const actions = useProjectActions(project?.name);
  useEffect(() => {
    if (!project || !actions.some((a) => a.shortcut)) return undefined;
    const onKey = (e) => {
      if (e.repeat || document.querySelector('[role=dialog]')) return;
      const s = shortcutOf(e); if (!s) return;
      if (RESERVED.has(s)) return;
      // AltGr arrives as Ctrl+Alt: while typing it makes characters, so it never runs an action
      const el = e.target; const typing = el?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el?.tagName ?? '');
      if (typing && e.ctrlKey && e.altKey) return;
      const a = actions.find((x) => x.shortcut === s); if (!a) return;
      e.preventDefault();
      runProjectAction(project, a);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [project, actions]);
  return null;
}
