// The painted ball of the home screen: the big sibling of the project dots (project-icon.jsx), brush strokes of many
// colours that drift slowly as if the paint were still wet. Layers and motion live in app.css (.orb-ball*); only
// transforms and opacity move.
// While a voice reads the greeting the ball is the one speaking: it follows the beat of the voice (lib/voice.js), one
// swell per syllable, with a glow behind it that grows and fades with each one.
import { useEffect, useRef } from 'react';
import { cn } from '@/lib/utils.js';
import { onVoiceBeat } from '@/lib/voice.js';

// How the ball follows a beat: the syllable dies away over FADE ms, and the ball trails it by FOLLOW ms, so it moves
// like something with weight instead of flickering.
const FADE = 120;
const FOLLOW = 45;
const SWELL = 0.14;
const calm = () => document.documentElement.dataset.motion === 'minima' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// size: the diameter in CSS pixels.
export function OrbBall({ size = 60, speaking = false, className }) {
  const ball = useRef(null);
  const halo = useRef(null);
  useEffect(() => {
    let level = 0;
    let target = 0;
    let last = 0;
    let frame = 0;
    const paint = (v) => {
      if (!ball.current || !halo.current) return;
      ball.current.style.scale = v ? String(1 + SWELL * v) : '';
      halo.current.style.scale = v ? String(1 + 0.36 * v) : '';
      halo.current.style.opacity = v ? String(Math.min(0.85, 0.95 * v)) : '';
    };
    const step = (t) => {
      const dt = last ? Math.min(50, t - last) : 16;
      last = t;
      target *= Math.exp(-dt / FADE);
      level += (target - level) * Math.min(1, dt / FOLLOW);
      if (level < 0.004 && target < 0.004) { level = 0; target = 0; last = 0; frame = 0; paint(0); return; }
      paint(level);
      frame = requestAnimationFrame(step);
    };
    const off = onVoiceBeat((strength) => {
      if (calm()) return;
      target = Math.max(target, strength);
      if (!frame) frame = requestAnimationFrame(step);
    });
    return () => { off(); cancelAnimationFrame(frame); paint(0); };
  }, []);
  return (
    <span className={cn('orb-ball-stage', className)} style={{ '--d': `${size}px` }} data-speaking={speaking ? '' : undefined} aria-hidden="true" data-testid="orb-ball">
      <span className="orb-ball-halo" ref={halo} />
      <span className="orb-ball" ref={ball}><i className="orb-ball-base" /><i className="orb-ball-wash1" /><i className="orb-ball-wash2" /><i className="orb-ball-bristles" /></span>
    </span>
  );
}
