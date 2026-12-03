// Whether motion should be skipped: the system asks for less, or «Movimiento: mínimo» is set in Ajustes.
export const reducedMotion = () => document.documentElement.dataset.motion === 'minima'
  || (typeof matchMedia === 'function' && Boolean(matchMedia('(prefers-reduced-motion: reduce)').matches));

// Smooth scrolling unless motion is reduced: the value for scrollIntoView's behavior option.
export const scrollBehavior = () => (reducedMotion() ? 'auto' : 'smooth');
