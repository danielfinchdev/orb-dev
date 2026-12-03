// Projects: the folders inside the assistant's folder (plus any linked one), with git and GitHub actions.
import { useEffect, useState } from 'react';
import { FolderGit2, FolderPlus, FolderOpen, Pin, MessageSquare, NotebookPen, Unlink, GitBranch, Save, Upload, GitPullRequest, Folder, ScanSearch, ShieldCheck, PencilLine, Ellipsis, CircleCheckBig, Trash2, Undo2 } from 'lucide-react';
import { notifyOk } from '@/lib/notify.js';
import { PageHeader, PageBody, BackButton } from '@/components/page.jsx';
import { createProjectFlow, linkFolderFlow, cloneRepoFlow, CATEGORIES } from '@/components/project-actions.jsx';
import { finishFlow, deleteProjectFlow, renameFlow, unlinkFlow, commitFlow, publishFlow, pushFlow } from '@/components/project-flows.jsx';
import { GithubCard, ContributionGraph } from '@/components/project-github.jsx';
import { ProjectsPc } from './projects-pc.jsx';
import { askReview, askSecurityReview } from './tasks.jsx';
import { Button } from '@/components/ui/button.jsx';
import { Badge, Card, CardContent, CardHeader, CardTitle, CardDescription, Empty, PathText, Spinner } from '@/components/ui/basic.jsx';
import { BubbleTip, DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/overlay.jsx';
import { useStore, call, act, go, bridge, refresh, phoneLayout, fullPc } from '@/lib/store.js';
import { cn, baseName } from '@/lib/utils.js';
import { usePress } from '@/lib/use-press.js';
import { GithubIcon } from '@/components/agent-icon.jsx';
import { useT, useLocale } from '@/lib/i18n.js';
import { quiet } from '@/lib/quiet.js';

// extensions.jsx deletes a project's copy of an MCP server with the same flow.
export { deleteProjectFlow };

// Right click (or a long press on the phone, or its «…»): what can be done with the whole project. Deleting is the PC's
// and only for a folder inside a category (a linked one is «Desvincular», in its card).
function ProjectMenu({ p, open, setOpen, phone }) {
  const t = useT();
  return (
    <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
      <DropdownMenuTrigger asChild>
        <button type="button" className={cn('text-muted-foreground hover:text-foreground hover:bg-accent mr-2 grid size-7 shrink-0 cursor-pointer place-items-center rounded-md', phone ? '' : 'opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100')} aria-label={t('projects.menu', { name: p.name })} data-testid="project-menu" onClick={(e) => e.stopPropagation()}>
          <Ellipsis className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56" data-testid="project-menu-list">
        <DropdownMenuItem onSelect={() => finishFlow(p, t)} data-testid="project-finish"><CircleCheckBig />{t('projects.finish.title')}</DropdownMenuItem>
        {bridge.mobile || !p.inHome ? null : (<><DropdownMenuSeparator /><DropdownMenuItem variant="destructive" onSelect={() => deleteProjectFlow(p, t)} data-testid="project-delete"><Trash2 />{t('projects.delete.title')}</DropdownMenuItem></>)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ProjectRow({ p, selected, phone, onOpen }) { // selected: the name of the project open beside the list
  const t = useT();
  const [menu, setMenu] = useState(false);
  const press = usePress(() => setMenu(true));
  return (
    <div className={cn('group/row flex items-center border-b transition-colors hover:bg-accent/50', !phone && selected === p.name && 'bg-accent')} {...press}>
      <button type="button" onClick={() => onOpen(p.name)} className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 px-4 py-3 text-left" data-testid="project-row">
        <Folder className={cn('size-4 shrink-0', p.active ? 'text-primary-text' : 'text-muted-foreground')} />
        {/* The phone: the name only (the category is the group's title); the PC also shows the folder. */}
        <div className="grid min-w-0 flex-1"><div className="truncate" title={p.name}>{p.name}</div>{bridge.mobile ? null : <PathText path={p.path} className="text-muted-foreground text-micro" />}</div>
        {p.open ? <Badge variant="info">{t(p.open === 1 ? 'projects.openOne' : 'projects.openOther', { n: p.open })}</Badge> : null}
        {p.active ? <Pin className="text-primary-text size-3.5" /> : null}
      </button>
      <ProjectMenu p={p} open={menu} setOpen={setMenu} phone={phone} />
    </div>
  );
}

// «Finalizados»: the projects the user finished, with «Reabrir».
function FinishedList({ list, onReopened }) {
  const t = useT();
  const locale = useLocale();
  const reopen = async (x) => { const name = await act(call('projects.reopen', { key: x.key })); if (name) { notifyOk(t('projects.reopen.done', { name })); await refresh().catch(quiet); onReopened(name); } };
  return list.map((x) => (
    <div key={x.key} className="flex items-center gap-3 border-b px-4 py-3" data-testid="project-finished">
      <CircleCheckBig className="text-muted-foreground size-4 shrink-0" />
      <div className="grid min-w-0 flex-1">
        <div className="truncate">{x.name}</div>
        <div className="text-muted-foreground truncate text-micro">{bridge.mobile ? t(`comp.projects.category.${x.category ?? 'other'}`) : x.path} · {t('projects.finished.on', { date: new Date(x.at).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' }) })}</div>
      </div>
      <Button size="sm" variant="outline" onClick={() => reopen(x)} data-testid="project-reopen"><Undo2 />{t('projects.reopen')}</Button>
    </div>
  ));
}

function ProjectDetail({ p, onRenamed }) {
  const t = useT();
  const [info, setInfo] = useState(null);
  const rename = () => renameFlow(p, t, onRenamed);
  const load = () => { setInfo(null); call('projects.info', { name: p.name }).then(setInfo).catch((e) => setInfo({ git: false, error: e.message })); };
  useEffect(load, [p.name]); // eslint-disable-line react-hooks/exhaustive-deps
  const commit = () => commitFlow(p, t, load);
  const publish = () => publishFlow(p, t, load);
  return (
    <Card className="gap-5">
      <CardHeader className="flex-row items-start gap-3">
        <Folder className="text-primary-text mt-0.5 size-5 shrink-0" />
        {/* the phone shows where it is in Orb's words (category › folder), never the PC's path. */}
        <div className="min-w-0 flex-1"><CardTitle className="flex min-w-0 items-center gap-2 text-title wrap-anywhere">{p.name}</CardTitle>{bridge.mobile ? <CardDescription className="mt-1 text-xs break-words">{t(`comp.projects.category.${p.category ?? 'other'}`)} › {baseName(p.path)}</CardDescription> : <CardDescription className="mt-1 font-mono text-xs break-all">{p.path}</CardDescription>}</div>
        {p.active ? <Badge><Pin />{t('projects.workProject')}</Badge> : null}
      </CardHeader>
      <CardContent className="flex flex-wrap gap-2">
        {!p.active ? <Button size="sm" onClick={() => act(call('projects.setActive', { name: p.name }), t('projects.setActive.done', { name: p.name }))}><Pin />{t('projects.setActive')}</Button> : null}
        {bridge.mobile ? null : <Button size="sm" variant="outline" onClick={() => act(bridge.openPath(p.path))}><FolderOpen />{t('projects.openFolder')}</Button>}
        <Button size="sm" variant="outline" onClick={async () => { await act(call('projects.setActive', { name: p.name })); go('chat'); }}><MessageSquare />{t('projects.chatHere')}</Button>
        <BubbleTip title={t('projects.review')} text={t('projects.reviewTip')}><Button size="sm" variant="outline" onClick={() => askReview({ project: p.name })} data-testid="project-review"><ScanSearch />{t('projects.review')}</Button></BubbleTip>
        <BubbleTip title={t('projects.security')} text={t('projects.securityTip')}><Button size="sm" variant="outline" onClick={() => askSecurityReview({ project: p.name })} data-testid="project-security"><ShieldCheck />{t('projects.security')}</Button></BubbleTip>
        <Button size="sm" variant="outline" onClick={() => go({ view: 'logs', name: p.name })}><NotebookPen />{t('projects.log')}</Button>
        <BubbleTip title={t('projects.rename.title')} text={p.open ? t('projects.rename.busy') : undefined}><span><Button size="sm" variant="outline" disabled={Boolean(p.open)} onClick={rename} data-testid="project-rename"><PencilLine />{t('projects.rename.title')}</Button></span></BubbleTip>
        {!p.inHome ? <Button size="sm" variant="danger" onClick={() => unlinkFlow(p, t)}><Unlink />{t('projects.unlink.ok')}</Button> : null}
      </CardContent>
      {p.notes ? <CardContent className="text-muted-foreground text-sm">{p.notes}</CardContent> : null}
      <CardContent className="grid gap-3">
        <div className="text-muted-foreground flex items-center gap-1.5 text-xs"><GitBranch className="size-3.5" />{t('projects.git')}</div>
        {!info ? <Spinner /> : !info.git ? <p className="text-muted-foreground text-sm">{info.error ?? t('projects.noGit')}</p> : (<>
          <dl className="grid grid-cols-[140px_1fr] gap-x-4 gap-y-1.5 text-control">
            <dt className="text-muted-foreground">{t('projects.branch')}</dt><dd className="min-w-0 font-mono text-xs break-all">{info.branch}</dd>
            <dt className="text-muted-foreground">{t('projects.changes')}</dt><dd>{info.changes ? t('projects.filesN', { n: info.changes }) : t('projects.none')}</dd>
            <dt className="text-muted-foreground">{t('projects.remote')}</dt><dd className="break-all">{info.remote ?? t('projects.unpublished')}</dd>
            {info.ahead != null ? <><dt className="text-muted-foreground">{t('projects.ahead')}</dt><dd>{t('projects.commitsN', { n: info.ahead })}</dd></> : null}
          </dl>
          <div className="flex flex-wrap gap-2">
            {info.changes ? <Button size="sm" variant="outline" onClick={commit}><Save />{t('projects.commitBtn')}</Button> : null}
            {info.remote ? <Button size="sm" variant="outline" onClick={() => pushFlow(p, info, t, load)}><Upload />{t('projects.pushBtn')}</Button>
              : <Button size="sm" variant="outline" onClick={publish}><GithubIcon />{t('projects.publish.title')}</Button>}
          </div>
          {info.branches?.length > 1 ? <div className="flex flex-wrap gap-1.5">{info.branches.map((b) => <Badge key={b} variant="secondary" className="max-w-full min-w-0 font-mono font-normal" title={b}><span className="truncate">{b}</span></Badge>)}</div> : null}
          {info.prs?.length ? <div className="grid gap-1.5"><div className="text-muted-foreground text-xs">{t('projects.prs')}</div>{info.prs.map((pr) => <a key={pr.number} className="flex cursor-pointer items-center gap-2 text-sm hover:underline" onClick={() => bridge.openExternal(pr.url)}><GitPullRequest className="text-success size-4" />#{pr.number} {pr.title}<span className="text-muted-foreground text-xs">{pr.headRefName}</span></a>)}</div> : null}
        </>)}
      </CardContent>
    </Card>
  );
}

// The PC app has the mock-up's list and page; the phone and a computer's browser linked with an Orb keep the card layout.
export function ProjectsView({ route }) {
  return fullPc() ? <ProjectsPc route={route} /> : <ProjectsLegacy route={route} />;
}

function ProjectsLegacy({ route }) {
  const t = useT();
  const projects = useStore((s) => s.projects);
  const app = useStore((s) => s.app);
  const version = useStore((s) => s.version);
  const phone = phoneLayout();
  const [tab, setTab] = useState('active');
  const [finished, setFinished] = useState([]);
  useEffect(() => { let alive = true; call('projects.finished').then((l) => alive && setFinished(l ?? [])).catch(quiet); return () => { alive = false; }; }, [version]);
  const showing = finished.length ? tab : 'active';
  const [selected, setSelected] = useState(route.name ?? (phone ? null : app.activeProject?.name ?? projects[0]?.name ?? null));
  const current = projects.find((p) => p.name === selected) ?? null;
  // the phone: a project opens on a screen of its own (the back arrow, or Android's back, returns to the list).
  const open = (name) => (phone ? go({ view: 'projects', name }) : setSelected(name));
  const pick = (p) => p && open(p.name);
  const shown = phone && route.name ? projects.find((p) => p.name === route.name) : null;
  if (shown) return (
    <>
      <PageHeader back={<BackButton to={{ view: 'projects' }} />} title={shown.name} />
      <PageBody className="px-3 py-3"><ProjectDetail key={shown.name} p={shown} onRenamed={(name) => go({ view: 'projects', name })} /></PageBody>
    </>
  );
  return (
    <>
      <PageHeader icon={<FolderGit2 className="text-primary-text size-5" />} title={t('projects.title')} meta={app.home && !bridge.mobile ? t('projects.meta', { home: app.home }) : t('projects.metaRemote')}>
        {bridge.mobile ? null : <><Button size="sm" variant="ghost" onClick={async () => pick(await cloneRepoFlow())}><GithubIcon />{t('projects.clone')}</Button>
        <Button size="sm" variant="ghost" onClick={async () => pick(await linkFolderFlow())}><FolderOpen />{t('projects.link')}</Button></>}
        <Button size="sm" onClick={async () => pick(await createProjectFlow())}><FolderPlus />{t('projects.create')}</Button>
      </PageHeader>
      <PageBody className="md:pb-28">
        <div className="grid gap-4">
          {bridge.mobile ? null : <><GithubCard /><ContributionGraph /></>}
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(280px,1fr)_minmax(400px,1.4fr)]">
            <Card className="gap-0 overflow-hidden py-0">
              {finished.length ? (
                <div className="flex gap-1 border-b px-2 py-1.5" role="tablist">
                  {[['active', t('projects.tab.active')], ['finished', t('projects.tab.finished', { n: finished.length })]].map(([id, label]) => (
                    <button key={id} type="button" role="tab" aria-selected={showing === id} onClick={() => setTab(id)} data-testid={`projects-tab-${id}`}
                      className={cn('cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium', showing === id ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground')}>{label}</button>
                  ))}
                </div>
              ) : null}
              {showing === 'finished' ? <FinishedList list={finished} onReopened={(name) => { setTab('active'); open(name); }} /> : projects.length ? [...CATEGORIES, null].map((cat) => {
                // Grouped by category (windows, linux, ios, android, web, multi); linked folders outside Orb's folder go last.
                const list = projects.filter((p) => (p.category ?? null) === cat);
                return list.length ? (
                  <div key={cat ?? 'other'} data-testid={`category-${cat ?? 'other'}`}>
                    <div className="text-muted-foreground bg-muted/40 border-b px-4 py-1.5 text-micro font-medium tracking-wide uppercase">{t(`comp.projects.category.${cat ?? 'other'}`)}</div>
                    {list.map((p) => <ProjectRow key={p.name} p={p} selected={selected} phone={phone} onOpen={open} />)}
                  </div>
                ) : null;
              }) : <Empty icon={FolderGit2} title={t('projects.empty.title')}>{app.home ? t('projects.empty.hint', { home: app.home }) : t('projects.empty.hintRemote')}</Empty>}
            </Card>
            {phone ? null : current ? <ProjectDetail key={current.name} p={current} onRenamed={setSelected} /> : <Card><Empty icon={Folder} title={t('projects.pick')} /></Card>}
          </div>
        </div>
      </PageBody>
    </>
  );
}
