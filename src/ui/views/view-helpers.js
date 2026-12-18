// Small helpers shared by several views.
import { useEffect, useRef, useState } from 'react';
import { notifyError } from '@/lib/notify.js';
import { useStore } from '@/lib/store.js';

// The store's `version` moves about once a second while agents work. Views that read a list from the engine depend on
// this one instead: it follows `version` but lets at most one read through every `ms`.
export function useSlowVersion(ms = 5000) {
  const version = useStore((s) => s.version);
  const [slow, setSlow] = useState(version);
  const at = useRef(Date.now());
  useEffect(() => {
    const wait = Math.max(0, ms - (Date.now() - at.current));
    const fire = () => { at.current = Date.now(); setSlow(version); };
    if (version === slow) return undefined;
    if (wait === 0) { fire(); return undefined; }
    const h = setTimeout(fire, wait);
    return () => clearTimeout(h);
  }, [version, slow, ms]);
  return slow;
}

// Copies text; reports a failure (no Clipboard API on a page that is not a secure context, or a refused write) with a
// toast instead of throwing. Resolves true when the text was copied.
export function copyText(text, t) {
  const write = navigator.clipboard?.writeText ? navigator.clipboard.writeText(text) : Promise.reject(new Error('no clipboard'));
  return write.then(() => true, () => { notifyError(t('app.copyFailed')); return false; });
}
