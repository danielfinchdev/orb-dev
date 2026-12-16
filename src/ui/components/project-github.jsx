// GitHub's side of the projects: the account state (gh) and the contribution squares of the profile.
import { useEffect, useState } from 'react';
import { CircleDot, GitPullRequest, RefreshCw } from 'lucide-react';
import { Badge, Card, Spinner } from '@/components/ui/basic.jsx';
import { Button } from '@/components/ui/button.jsx';
import { BubbleTip } from '@/components/ui/overlay.jsx';
import { GithubIcon } from '@/components/agent-icon.jsx';
import { call, act, bridge, go } from '@/lib/store.js';
import { askNewTask } from '@/components/new-task.jsx';
import { issueBrief } from '../../shared/issue-brief.mjs';
import { useT, useLocale } from '@/lib/i18n.js';

// project: the project's name; when given, the card also lists its open PRs and issues (read-only, through gh).
export function GithubCard({ project }) {
  const t = useT();
  const [gh, setGh] = useState(null);
  const load = () => { setGh(null); call('github.status').then(setGh).catch((e) => setGh({ error: e.message })); };
  useEffect(load, []);
  return (
    <div className="grid gap-3">
    {/* in a narrow window the state and its buttons go under the text (the text was left with a word per line). */}
    <Card className="flex-row flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3.5">
      <GithubIcon className="size-5 shrink-0" />
      <div className="min-w-[12rem] flex-1">
        <div className="text-body font-medium">GitHub</div>
        <div className="text-muted-foreground text-xs">{t('projects.gh.desc')}</div>
      </div>
      <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">
        {!gh ? <Spinner /> : !gh.installed ? (<><Badge variant="secondary">{t('projects.gh.notInstalled')}</Badge><Button size="sm" variant="outline" onClick={() => bridge.openExternal('https://cli.github.com/')}>{t('projects.gh.download')}</Button></>)
          : gh.loggedIn ? <Badge variant="success" className="max-w-full truncate">{t('projects.gh.connected', { user: gh.user ?? '?' })}</Badge>
            : (<><Badge variant="destructive">{t('projects.gh.noSession')}</Badge><Button size="sm" onClick={() => act(call('github.login'), t('projects.gh.login.done'))}>{t('projects.gh.login')}</Button></>)}
        <BubbleTip title={t('projects.gh.check')}><Button size="icon-sm" variant="ghost" onClick={load} aria-label={t('projects.gh.check')}><RefreshCw /></Button></BubbleTip>
      </div>
    </Card>
    {project && gh?.loggedIn ? <ProjectGithubLists project={project} /> : null}
    </div>
  );
}

// The project's open PRs (with «Traer comentarios del PR») and open issues (with «Crear encargo»). Reads only: nothing
// here publishes, comments or closes anything.
function ProjectGithubLists({ project }) {
  const t = useT();
  const [prs, setPrs] = useState(null); const [issues, setIssues] = useState(null); const [error, setError] = useState(null);
  const [open, setOpen] = useState(null); // { number, comments }
  useEffect(() => {
    let alive = true;
    call('projects.prs', { name: project, state: 'open' }).then((r) => alive && setPrs(Array.isArray(r) ? r : [])).catch((e) => alive && (setPrs([]), setError(e?.message ?? String(e))));
    call('projects.issues', { name: project }).then((r) => alive && setIssues(r)).catch((e) => alive && (setIssues([]), setError(e?.message ?? String(e))));
    return () => { alive = false; };
  }, [project]);
  const bring = async (pr) => {
    try { setOpen({ number: pr.number, comments: await call('projects.prReviewComments', { name: project, number: pr.number }) }); } catch (e) { setError(e?.message ?? String(e)); }
  };
  const toTask = async (prefill) => { const made = await askNewTask(t, [project], project, null, prefill); if (made?.id) go({ view: 'tasks', id: made.id }); };
  const prTask = (o) => toTask({ title: t('projects.gh.prTaskTitle', { n: o.number }), description: o.comments.map((c) => `${c.path}:${c.line}${c.author ? ` (@${c.author})` : ''}\n${c.body.split('\n').map((l) => `> ${l}`).join('\n')}`).join('\n\n') });
  if (prs === null && issues === null) return null;
  const row = 'flex items-center gap-2 border-t px-1 py-1.5 text-control first:border-t-0';
  return (
    <Card className="gap-3 px-5 py-3.5" data-testid="project-gh-lists">
      {error ? <div className="text-destructive text-xs">{t('projects.gh.readFailed', { msg: error })}</div> : null}
      {prs?.length ? (
        <div className="grid" data-testid="project-gh-prs">
          <b className="mb-1 text-control font-medium">{t('projects.gh.prs')}</b>
          {prs.map((pr) => (
            <div key={pr.number} className={row}><GitPullRequest className="text-muted-foreground size-3.5 shrink-0" /><span className="min-w-0 flex-1 truncate">#{pr.number} {pr.title}</span>
              <Button size="xs" variant="outline" onClick={() => bring(pr)} data-testid="project-pr-comments">{t('turns.prComments')}</Button></div>
          ))}
          {open ? (
            <div className="bg-accent/30 mt-2 grid gap-1.5 rounded-md border p-2.5 text-xs" data-testid="project-pr-comment-list">
              <b className="font-medium">{t('projects.gh.prCommentsTitle', { n: open.number })}</b>
              {open.comments.length ? open.comments.map((c) => <div key={c.id} className="break-words"><span className="font-mono">{c.path}:{c.line}</span>{c.author ? <span className="text-muted-foreground"> @{c.author}</span> : null} {c.body}</div>) : <span className="text-muted-foreground">{t('projects.gh.prNoComments')}</span>}
              {open.comments.length ? <div><Button size="xs" onClick={() => prTask(open)} data-testid="project-pr-task">{t('projects.gh.prTask')}</Button></div> : null}
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="grid" data-testid="project-gh-issues">
        <b className="mb-1 text-control font-medium">{t('projects.gh.issues')}</b>
        {issues === null ? <Spinner /> : issues.length ? issues.map((i) => (
          <div key={i.number} className={row}><CircleDot className="text-muted-foreground size-3.5 shrink-0" /><span className="min-w-0 flex-1 truncate">#{i.number} {i.title}</span>
            <Button size="xs" variant="outline" onClick={() => toTask(issueBrief(i))} data-testid="project-issue-task">{t('projects.gh.issueNew')}</Button></div>
        )) : <span className="text-muted-foreground text-xs">{t('projects.gh.noIssues')}</span>}
      </div>
    </Card>
  );
}

// the green squares of the user's GitHub profile (last year), right under the GitHub card. Real data from GitHub;
// the day under the pointer is told below the grid (no browser tooltips).
export function ContributionGraph() {
  const t = useT();
  const locale = useLocale();
  const [data, setData] = useState(undefined);
  const [hover, setHover] = useState(null);
  useEffect(() => { let alive = true; call('github.contributions').then((d) => alive && setData(d)).catch(() => alive && setData(null)); return () => { alive = false; }; }, []);
  if (data === undefined) return null;
  if (!data) return null;
  const fmt = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' });
  return (
    <Card className="gap-2 px-5 py-3.5" data-testid="gh-contributions">
      <div className="flex items-baseline justify-between gap-3 text-xs">
        <span className="font-medium">{t('projects.gh.contributions', { n: data.total.toLocaleString(locale) })}</span>
        <span className="text-muted-foreground truncate">{hover ? t('projects.gh.day', { n: hover.count, date: fmt(hover.date) }) : `@${data.user}`}</span>
      </div>
      <div className="overflow-x-auto">
        <div className="gh-graph inline-grid grid-flow-col gap-[3px]" style={{ gridTemplateRows: 'repeat(7, 10px)' }} role="img" aria-label={t('projects.gh.contributions', { n: data.total })} onMouseLeave={() => setHover(null)}>
          {data.weeks.flatMap((w, wi) => w.map((d) => <span key={d.date} className="gh-cell size-[10px] rounded-[2px]" data-level={d.level} style={wi === 0 ? { gridRowStart: new Date(`${d.date}T12:00:00`).getDay() + 1 } : undefined} onMouseEnter={() => setHover(d)} />))}
        </div>
      </div>
      <div className="text-muted-foreground flex items-center justify-end gap-1 text-micro">{t('projects.gh.less')}{[0, 1, 2, 3, 4].map((l) => <span key={l} className="gh-cell size-[10px] rounded-[2px]" data-level={l} />)}{t('projects.gh.more')}</div>
    </Card>
  );
}
