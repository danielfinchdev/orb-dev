import { useLayoutEffect, useRef } from 'react';
import { Wordmark } from './wordmark.jsx';
import { bridge } from '@/lib/store.js';
import { reducedMotion } from '@/lib/motion.js';

// The loading screen: the window's background and the wordmark in its centre, nothing else (so it needs no language).
// Its dot breathes while Orb loads. index.html carries the same markup for the first paint.
// When it goes away (the first real screen is ready) a copy of it stays on top for a moment and fades out, so the hand
// over is soft; the copy never takes a click and is removed by itself.
export function Splash() {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const node = ref.current;
    return () => {
      if (!node || reducedMotion()) return;
      const ghost = node.cloneNode(true);
      ghost.classList.add('splash-ghost');
      ghost.removeAttribute('role'); ghost.removeAttribute('aria-busy'); ghost.removeAttribute('data-testid');
      ghost.setAttribute('aria-hidden', 'true');
      // the window's drag strip belongs to the real screen from now on
      ghost.querySelector('.splash-drag')?.remove();
      const done = () => ghost.remove();
      ghost.addEventListener('animationend', done);
      setTimeout(done, 400);
      document.body.append(ghost);
    };
  }, []);
  return (
    <div ref={ref} className="splash" role="status" aria-busy="true" data-testid="splash">
      {/* the PC's window is still moved from the top edge while it is on screen */}
      {bridge.mobile ? null : <div className="splash-drag app-titlebar" aria-hidden="true" />}
      <Wordmark size="lg" testId="splash-wordmark" />
    </div>
  );
}

// The top of every start screen: the PC's strip that moves the window (as before) and, on the PC and on a phone, the
// wordmark centred at the top. The logo takes no click, so it never gets in the way of the screen under it.
export function StartStrip({ above = false }) {
  return (
    <>
      {bridge.mobile ? null : <div className="app-titlebar fixed inset-x-0 top-0 z-40 h-14" aria-hidden="true" />}
      <div className={above ? 'start-logo start-logo-above' : 'start-logo'}><Wordmark testId="start-wordmark" /></div>
    </>
  );
}
