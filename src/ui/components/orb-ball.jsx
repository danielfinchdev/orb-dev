// The painted ball of the home screen: the big sibling of the project dots (project-icon.jsx), brush strokes of many
// colours that drift slowly as if the paint were still wet. Layers and motion live in app.css (.orb-ball*); only
// transforms and opacity move. While a voice reads the greeting it swells gently, and it always finishes the swell it is
// in before coming to rest.
import { useState } from 'react';
import { cn } from '@/lib/utils.js';

// size: the diameter in CSS pixels.
export function OrbBall({ size = 60, speaking = false, className }) {
  const [swelling, setSwelling] = useState(speaking);
  if (speaking && !swelling) setSwelling(true);
  const rest = (e) => { if (!speaking && e.animationName === 'orb-ball-swell') setSwelling(false); };
  return (
    <span className={cn('orb-ball', className)} style={{ '--d': `${size}px` }} data-speaking={swelling ? '' : undefined} onAnimationIteration={rest} aria-hidden="true" data-testid="orb-ball">
      <i className="orb-ball-base" /><i className="orb-ball-wash1" /><i className="orb-ball-wash2" /><i className="orb-ball-bristles" />
    </span>
  );
}
