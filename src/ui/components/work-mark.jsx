// The mark that says «Orb is working»: one of four original marks (an orbit, a stroke of ink, a breathing orb, a quill) in
// three states (thinking, writing, using a tool), with the three dots when it stands beside a line of text. It replaces only
// the picture of the old spinners: the text, the time and the buttons next to it stay where they were.
// All the motion is CSS on transform and opacity (work-mark.css); this file only chooses the mark and stops it from running
// while nobody can see it.
import { useEffect, useRef, useState } from 'react';
import './work-mark.css';
import { markFor } from '@/lib/work-mark.js';

// the quill is drawn here, in Orb's own lines: a feather with a spine and three barbs, and a line it writes on
const SHAPES = {
  orbit: (
    <>
      <circle cx="24" cy="24" r="15" fill="none" stroke="currentColor" strokeOpacity=".28" strokeWidth="2" />
      <g className="full" data-part="o1"><circle cx="24" cy="9" r="3.6" fill="currentColor" /></g>
      <g className="full" data-part="second"><circle cx="24" cy="39" r="2.6" fill="currentColor" /></g>
      <circle data-part="core" cx="24" cy="24" r="5" fill="currentColor" />
      <g className="full" data-part="tool"><rect x="19.5" y="19.5" width="9" height="9" rx="2" fill="currentColor" /><rect x="22" y="12" width="4" height="5" rx="1" fill="currentColor" /></g>
    </>
  ),
  ink: (
    <>
      <circle cx="8" cy="24" r="4" fill="currentColor" />
      <rect className="ln l1" x="16" y="12" width="26" height="5" rx="2.5" fill="currentColor" />
      <rect className="ln l2" x="16" y="22" width="18" height="5" rx="2.5" fill="currentColor" />
      <rect className="ln l3" x="16" y="32" width="22" height="5" rx="2.5" fill="currentColor" />
      <rect data-part="tool" x="14" y="30" width="5" height="9" rx="2" fill="currentColor" />
    </>
  ),
  breath: (
    <>
      <circle data-part="halo" cx="24" cy="24" r="21" fill="currentColor" opacity=".25" />
      <circle data-part="ripple" cx="24" cy="24" r="16" fill="none" stroke="currentColor" strokeWidth="2" />
      <circle data-part="body" cx="24" cy="24" r="12" fill="currentColor" />
      <circle cx="20" cy="20" r="3.4" fill="var(--background, #fff)" opacity=".5" />
      <g className="full" data-part="sat"><rect x="21.5" y="2" width="5" height="5" rx="1.5" fill="currentColor" /></g>
    </>
  ),
  quill: (
    <>
      <rect data-part="line" x="8" y="42" width="32" height="3" rx="1.5" fill="currentColor" />
      <g data-part="pen">
        <path d="M41 5C30 6 17 13 12 25C10 30 10 36 11 40C16 37 21 35 26 33C36 29 40 19 41 5Z" fill="currentColor" />
        <path d="M9 44 38 9" fill="none" stroke="var(--background, #fff)" strokeWidth="1.6" strokeLinecap="round" opacity=".55" />
        <path d="M17 26 23 21M20 31 28 24M25 34 31 28" fill="none" stroke="var(--background, #fff)" strokeWidth="1.2" strokeLinecap="round" opacity=".4" />
      </g>
      <rect data-part="tool" x="32" y="32" width="11" height="11" rx="3" fill="currentColor" />
    </>
  ),
};

// A moving mark stops while its window is hidden or the mark is scrolled out of sight.
function useVisible(ref) {
  const [shown, setShown] = useState(true);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    let inView = true;
    const sync = () => setShown(inView && !document.hidden);
    const io = typeof IntersectionObserver === 'function' ? new IntersectionObserver((entries) => { inView = entries.at(-1)?.isIntersecting ?? true; sync(); }) : null;
    io?.observe(el);
    document.addEventListener('visibilitychange', sync);
    sync();
    return () => { io?.disconnect(); document.removeEventListener('visibilitychange', sync); };
  }, [ref]);
  return shown;
}

// the three dots on their own, for a line whose mark is drawn elsewhere
export function WorkDots({ state = 'thinking' }) {
  return <span className="wm" data-s={state} aria-hidden="true"><span className="wm-dots"><i /><i /><i /></span></span>;
}

// seed: the turn's id (anything that stays the same during a turn and changes in the next one).
// label: when the mark is the only thing that says «working» (a tab, a list row) it carries the words.
export function WorkMark({ seed, state = 'thinking', size = 18, dots = false, label, className, ...rest }) {
  const ref = useRef(null);
  const shown = useVisible(ref);
  const mark = markFor(seed);
  return (
    <span ref={ref} className={className ? `wm ${className}` : 'wm'} data-mark={mark} data-s={state} data-paused={!shown} style={{ '--wm-size': `${size}px` }}
      role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} {...rest}>
      <svg className="wm-svg" viewBox="0 0 48 48" aria-hidden="true" focusable="false">{SHAPES[mark]}</svg>
      {dots ? <span className="wm-dots" aria-hidden="true"><i /><i /><i /></span> : null}
    </span>
  );
}
