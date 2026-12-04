// The pieces of the model selector that are not the lists themselves: the search box at the top of the menu, the
// consumption level of a model, the sentence that describes it and the narrow-screen test.
import { Search } from 'lucide-react';
import { bridge } from '@/lib/store.js';
import { cn } from '@/lib/utils.js';
import { useT } from '@/lib/i18n.js';
import { consumptionOf, describeKey } from '../../shared/model-facts.mjs';

// A phone (or a narrow or touch window): the menu must not pop the keyboard up when it opens.
export const isNarrow = () => Boolean(bridge.mobile) || Boolean(window.matchMedia?.('(max-width: 640px), (pointer: coarse)').matches);

// What a model is for, in two lines at most: our own short text for the families we know, otherwise what its agent says
// about it and, failing that, its kind. A name the user typed says so.
export function modelDescription(agent, m, t) {
  if (!m?.id) return null;
  if (m.typed) return t('brain.typed');
  const key = describeKey(agent.id, m, Boolean(m.older));
  return key ? t(key) : m.description || (m.tier ? t(`brain.tier.${m.tier}`) : null);
}

// bajo / medio / alto, as three bars and the words (the words are what a screen reader reads).
export function Consumption({ tier }) {
  const t = useT();
  const level = consumptionOf(tier);
  const n = { low: 1, mid: 2, high: 3 }[level];
  return (
    <span className="grid shrink-0 justify-items-end gap-1 pt-0.5" data-testid="model-consumption" data-level={level} title={t('brain.useLabel', { level: t(`brain.use.${level}`) })}>
      <span className="flex h-2.5 items-end gap-[2px]" aria-hidden="true">
        {[0, 1, 2].map((i) => <span key={i} className={cn('w-[3px] rounded-[1px]', i < n ? 'bg-primary-text' : 'bg-muted-foreground/25')} style={{ height: `${4 + i * 3}px` }} />)}
      </span>
      <span className="text-muted-foreground text-micro leading-none">{t(`brain.use.${level}`)}</span>
    </span>
  );
}

// The box at the very top of the menu. Its keys never reach the menu's own typeahead (it would jump the focus to an
// item); ArrowDown goes down into the list and Enter takes the first result.
export function BrainSearch({ inputRef, query, onQuery }) {
  const t = useT();
  const rows = (el) => [...(el.closest('[data-slot=menu-content]')?.querySelectorAll('[role=menuitem]:not([data-disabled])') ?? [])];
  const keys = (e) => {
    if (e.key === 'Tab') return;
    e.stopPropagation();
    if (e.key === 'ArrowDown') { e.preventDefault(); rows(e.currentTarget)[0]?.focus(); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      // a name no model matches is offered once per agent: Enter takes the chat's own agent, never whichever comes first
      const list = query.trim() ? rows(e.currentTarget).filter((r) => r.hasAttribute('data-brain-row')) : [];
      (list.find((r) => r.hasAttribute('data-brain-own')) ?? list[0])?.click();
    }
  };
  return (
    <div className="bg-popover sticky top-0 z-10 -mx-1 -mt-1 mb-1 px-2 pt-2 pb-1.5">
      <label className="bg-background focus-within:border-ring flex items-center gap-1.5 rounded-ctl border px-2">
        <Search className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
        <input ref={inputRef} type="text" value={query} onChange={(e) => onQuery(e.target.value)} onKeyDown={keys} placeholder={t('brain.search')} aria-label={t('brain.search')}
          enterKeyHint="search" autoComplete="off" autoCorrect="off" spellCheck={false} className="h-8 min-w-0 flex-1 bg-transparent text-control outline-none" data-testid="brain-search" />
      </label>
    </div>
  );
}
