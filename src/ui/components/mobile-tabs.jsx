// the phone: a simpler app. The sections are tabs at the bottom (Chats, Tareas, Proyectos; the rest is in
// the menu ☰ of each screen's bar, components/mobile-menu.jsx) instead of the sidebar. What only makes sense on the PC
// (Agentes, Ajustes, Modo experto, minijuegos, the themes) is not here.
import { MessagesSquare, ClipboardCheck, FolderGit2, Ellipsis } from 'lucide-react';
import { PageHeader } from './page.jsx';
import { useStore, go, anyChatBusy } from '@/lib/store.js';
import { cn } from '@/lib/utils.js';
import { useT } from '@/lib/i18n.js';
import { MoreContent } from './mobile-menu.jsx';
import { unreadOf } from '@/lib/inbox.js';
import { needsApproval } from '@/lib/task-approval.js';

// Which tab a screen belongs to.
// Chats · Tareas · Proyectos (a conversation belongs to Chats).
const TAB_OF = { chat: 'chats', session: 'chats', new: 'chats', chats: 'chats', tasks: 'tasks', projects: 'projects' };
const tabOf = (view) => TAB_OF[view] ?? 'more';

export function MobileTabs() {
  const t = useT();
  const route = useStore((s) => s.route);
  const chatBusy = useStore(anyChatBusy);
  const tasks = useStore((s) => s.tasks);
  const sessions = useStore((s) => s.sessions);
  const approvals = tasks.filter(needsApproval).length;
  const working = sessions.some((s) => s.kind === 'chat' && s.status === 'running') || chatBusy;
  const orbUnread = useStore((s) => unreadOf(s.orbInbox));
  const current = tabOf(route.view);
  const tabs = [
    { id: 'chats', icon: MessagesSquare, label: t('nav.chats'), testid: 'nav-chats', count: orbUnread, tone: 'primary', dot: working },
    { id: 'tasks', icon: ClipboardCheck, label: t('nav.tasks'), testid: 'nav-tasks', count: approvals },
    { id: 'projects', icon: FolderGit2, label: t('nav.projects'), testid: 'nav-projects' }
  ];
  return (
    <nav className="mobile-tabs theme-band bg-sidebar grid shrink-0 grid-cols-3 border-t" aria-label={t('app.menu')} data-testid="mobile-tabs">
      {tabs.map(({ id, icon: Icon, label, testid, count, dot, tone }) => {
        const active = current === id;
        return (
          <button key={id} type="button" onClick={() => go(id)} data-testid={testid} aria-current={active ? 'page' : undefined}
            className={cn('mobile-tab relative grid cursor-pointer justify-items-center gap-0.5 px-1 pt-2 pb-1.5 text-micro font-medium transition-colors', active ? 'text-primary-text' : 'text-muted-foreground')}>
            <span className={cn('mobile-tab-icon grid h-7 w-12 place-items-center rounded-full transition-colors', active && 'bg-primary-soft')}>
              <Icon className="size-5" />
            </span>
            <span className="max-w-full truncate">{label}</span>
            {count ? <span className={cn('absolute top-1 left-1/2 ml-2 min-w-5 rounded-full px-1 text-center text-micro leading-4 font-semibold tabular-nums', tone === 'primary' ? 'bg-primary text-primary-foreground' : 'bg-warning text-warning-foreground')} aria-label={String(count)} data-testid={`${testid}-count`}>{count > 99 ? '99+' : count}</span>
              : dot ? <span className="bg-primary-text absolute top-2 left-1/2 ml-3 size-2 animate-pulse rounded-full" /> : null}
          </button>
        );
      })}
    </nav>
  );
}

// «Más» (its content is the menu ☰'s; the screen stays for an old saved route or link).
export function MoreView() {
  const t = useT();
  return (
    <>
      <PageHeader icon={<Ellipsis className="text-primary-text size-5" />} title={t('nav.more')} />
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4" data-testid="mobile-more">
        <div className="mx-auto grid max-w-xl gap-4"><MoreContent /></div>
      </div>
    </>
  );
}
