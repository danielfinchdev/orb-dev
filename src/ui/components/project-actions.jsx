// Create / link / clone a project, and the project control under the assistant's message box.
import { FolderOpen, FolderPlus, FolderX, ChevronsUpDown, Check, Folder } from 'lucide-react';
import { notifyOk } from '@/lib/notify.js';
import { form, pickProject } from './dialogs.jsx';
import { Field, Input, Textarea } from './ui/basic.jsx';
import { Button } from './ui/button.jsx';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuLabel, Select, Switch } from './ui/overlay.jsx';
import { call, getState, act, bridge, useStore, refresh, newChat } from '@/lib/store.js';
import { baseName } from '@/lib/utils.js';
import { GithubIcon } from '@/components/agent-icon.jsx';
import { t, useT } from '@/lib/i18n.js';
import { newProjectProblem } from '../../shared/product.mjs';
import { CATEGORIES, PLATFORMS, MULTI, SHARED_DIR, DEFAULT_CATEGORY } from '../../shared/layout.mjs';
import { quiet } from '@/lib/quiet.js';

const home = () => getState().app?.home ?? '';
const sep = () => (home().includes('\\') ? '\\' : '/');
// Projects of Orb's folder live in one of its categories (windows, linux, ios, android, web, multi: src/shared/layout.mjs).
export { CATEGORIES };
// hint: the dialog that makes the folder shows where it will go instead of the generic line.
const CategoryField = ({ v, set, hint = t('comp.projects.categoryHint') }) => (
  <Field label={t('comp.projects.category')} hint={hint}>
    <Select className="w-full" value={v.category} onValueChange={(category) => set({ category })} options={CATEGORIES.map((value) => ({ value, label: t(`comp.projects.category.${value}`) }))} data-testid="project-category" />
  </Field>
);

// a multiplatform project (multi) is one folder and one repository: a subfolder per platform it has (at least one)
// and «compartido» for what they share.
const PlatformsField = ({ v, set }) => (
  <Field label={t('comp.projects.platforms')} hint={t('comp.projects.platformsHint')}>
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('comp.projects.platforms')}>
      {PLATFORMS.map((c) => {
        const on = v.platforms.includes(c);
        return <Button key={c} type="button" size="sm" variant={on ? 'default' : 'outline'} aria-pressed={on} onClick={() => set({ platforms: on ? (v.platforms.length > 1 ? v.platforms.filter((x) => x !== c) : v.platforms) : PLATFORMS.filter((x) => x === c || v.platforms.includes(x)) })} data-testid={`platform-${c}`}>{on ? <Check /> : null}{t(`comp.projects.category.${c}`)}</Button>;
      })}
    </div>
  </Field>
);
// On a phone (no folder of the PC is sent to it) the path starts at the category.
const folderOf = (v) => [home(), v.category, v.name.trim().replace(/[<>:"/\\|?*]/g, '')].filter(Boolean).join(sep());
// «Plantilla y git» off: the folder is made empty (no git, no platform subfolders).
const TemplateField = ({ v, set }) => (
  <div className="flex items-center justify-between gap-3">
    <div className="grid min-w-0 gap-0.5">
      <span id="project-template-label" className="text-control font-medium">{t('comp.projects.template')}</span>
      <span id="project-template-hint" className="text-muted-foreground text-caption">{t('comp.projects.templateHint')}</span>
    </div>
    <Switch checked={v.template !== false} onCheckedChange={(on) => set({ template: on === true })} aria-labelledby="project-template-label" aria-describedby="project-template-hint" data-testid="project-template" />
  </div>
);
const folderHint = (v) => (v.template === false ? t('comp.projects.emptyFolderHint', { path: folderOf(v) }) : v.category === MULTI ? t('comp.projects.multiFolderHint', { path: folderOf(v), list: [...v.platforms, SHARED_DIR].join(', ') }) : t('comp.projects.folderHint', { path: folderOf(v) }));

// Where the new project will go or, for a name that cannot be used, why: said as it is typed, with «Create» off.
const newProjectHint = (v) => {
  const problem = newProjectProblem(v.name);
  if (!problem) return folderHint(v);
  return <span className={v.name ? 'text-destructive' : undefined} data-testid="project-name-problem">{t(problem.key, { name: getState().app?.config?.assistantName, ...problem.vars })}</span>;
};

// «New chat»: choose where (one dialog, keys included), then open the empty chat there.
export async function startChatFlow() {
  const r = await pickProject();
  if (r) await newChat(r.project);
}
export async function createProjectFlow() {
  const p = await form(t('comp.projects.newTitle'), {
    initial: { name: '', notes: '', category: DEFAULT_CATEGORY, platforms: ['android', 'web'], template: true },
    body: (v, set) => (<>
      <Field label={t('comp.projects.name')}><Input autoFocus value={v.name} onChange={(e) => set({ name: e.target.value })} placeholder="webviaproject" maxLength={60} /></Field>
      <CategoryField v={v} set={set} hint={newProjectHint(v)} />
      {v.category === MULTI ? <PlatformsField v={v} set={set} /> : null}
      <TemplateField v={v} set={set} />
      <details className="border-border rounded-(--r-md) border px-3 py-2" data-testid="project-more-options">
        <summary className="text-muted-foreground cursor-pointer text-control">{t('comp.projects.moreOptions')}</summary>
        <div className="mt-2">
        <Field label={t('comp.projects.about')} hint={t('comp.projects.aboutHint')}><Textarea value={v.notes} onChange={(e) => set({ notes: e.target.value })} rows={3} /></Field>
        </div>
      </details>
    </>),
    ok: t('comp.projects.create'),
    okDisabled: (v) => Boolean(newProjectProblem(v.name)),
    onOk: (v) => call('projects.create', { name: v.name.trim(), notes: v.notes.trim(), category: v.category, ...(v.category === MULTI ? { platforms: v.platforms } : {}), ...(v.template ? {} : { template: false }) })
  });
  if (p) { notifyOk(t('comp.projects.created', { name: p.name })); await refresh().catch(quiet); }
  return p;
}

export async function linkFolderFlow() {
  const folder = await bridge.pickFolder(t('comp.projects.pickFolder'));
  if (!folder) return null;
  const p = await form(t('comp.projects.linkTitle'), {
    description: t('comp.projects.linkDesc'),
    initial: { name: baseName(folder) },
    body: (v, set) => (<>
      <div className="bg-muted rounded-lg px-3 py-2 font-mono text-xs break-all">{folder}</div>
      <Field label={t('comp.projects.projectName')}><Input autoFocus value={v.name} onChange={(e) => set({ name: e.target.value })} maxLength={60} /></Field>
    </>),
    ok: t('comp.projects.link'),
    onOk: (v) => call('projects.import', { name: v.name.trim(), folder })
  });
  if (p) { notifyOk(t('comp.projects.linked', { name: p.name })); await refresh().catch(quiet); }
  return p;
}

export async function cloneRepoFlow() {
  const p = await form(t('comp.projects.cloneTitle'), {
    description: t('comp.projects.cloneDesc', { home: home() }),
    initial: { repo: '', name: '', category: 'web' },
    body: (v, set) => (<>
      <CategoryField v={v} set={set} />
      <Field label={t('comp.projects.repo')}><Input autoFocus value={v.repo} onChange={(e) => set({ repo: e.target.value })} placeholder={t('comp.projects.repoPlaceholder')} /></Field>
      <Field label={t('comp.projects.projectNameOpt')}><Input value={v.name} onChange={(e) => set({ name: e.target.value })} maxLength={60} /></Field>
    </>),
    ok: t('comp.projects.clone'),
    onOk: (v) => call('projects.clone', { repo: v.repo.trim(), name: v.name.trim(), category: v.category })
  });
  if (p) { notifyOk(t('comp.projects.cloned', { path: p.path })); await refresh().catch(quiet); }
  return p;
}

// The working project of the assistant's chat: pick one, create one, link a folder, or clear it to pick another.
// conversation: the project of that conversation (otherwise, the working folder new conversations start in).
export function ProjectPicker({ conversation = null }) {
  const t = useT();
  const projects = useStore((s) => s.projects);
  const working = useStore((s) => s.app?.activeProject);
  const conv = useStore((s) => (conversation == null ? null : s.conversations?.find((c) => c.id === conversation) ?? null));
  const active = conversation == null ? working : conv?.project ? projects.find((p) => p.name === conv.project) ?? { name: conv.project } : null;
  const setActive = (name) => act(conversation == null ? call('projects.setActive', { name }) : call('conversations.update', { id: conversation, project: name }));
  return (
    <div className="flex items-center gap-1">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant={active ? 'soft' : 'outline'} size="xs" className="max-w-56" data-testid="project-picker">
            <Folder className="size-3.5" /><span className="truncate">{active ? active.name : t('comp.projects.pick')}</span><ChevronsUpDown className="size-3 opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          <DropdownMenuLabel>{t('comp.projects.inFolder')}</DropdownMenuLabel>
          {projects.length ? projects.map((p) => (
            <DropdownMenuItem key={p.name} onSelect={() => setActive(p.name)}>
              <Folder /><span className="flex-1 truncate">{p.name}</span>{active?.name === p.name ? <Check className="text-primary-text!" /> : null}
            </DropdownMenuItem>
          )) : <div className="text-muted-foreground px-2 py-1.5 text-xs">{t('comp.projects.none')}</div>}
          {/* without a folder. */}
          <DropdownMenuItem onSelect={() => setActive('')} data-testid="project-none">
            <FolderX /><span className="grid flex-1 leading-tight"><span className="truncate">{t('nav.loose')}</span><span className="text-muted-foreground text-xs">{t('comp.projects.noneHint')}</span></span>{!active ? <Check className="text-primary-text!" /> : null}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={async () => { const p = await createProjectFlow(); if (p) setActive(p.name); }}><FolderPlus />{t('comp.projects.newTitle')}</DropdownMenuItem>
          <DropdownMenuItem onSelect={async () => { const p = await linkFolderFlow(); if (p) setActive(p.name); }}><FolderOpen />{t('comp.projects.linkMenu')}</DropdownMenuItem>
          <DropdownMenuItem onSelect={async () => { const p = await cloneRepoFlow(); if (p) setActive(p.name); }}><GithubIcon />{t('comp.projects.cloneMenu')}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
