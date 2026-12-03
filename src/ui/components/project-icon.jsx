// a project's icon: its own (its favicon or app icon, or one chosen in Orb; engine/project-icons.mjs) or, without
// one, the mock-up's .pj: a small dot painted like a brush stroke of a few colours, always the same for that name.
import { useStore } from '@/lib/store.js';
import { cn } from '@/lib/utils.js';

// «hello-world-destruccion» → HW, «erp-polo-group» → EP, «kill» → KI.
export function initials(name) {
  const parts = String(name ?? '').split(/[-_\s.]+/).filter(Boolean);
  const text = parts.length > 1 ? parts[0][0] + parts[1][0] : (parts[0] ?? '?').slice(0, 2);
  return text.toUpperCase();
}

// The dot looks painted with one stroke of a brush loaded with several paints: bands of colour side by side across the
// stroke, faint bristle streaks along it and a soft light on top. The hash and the two main colours are the mock-up's
// shell's, so a project keeps the colours it has in the design. Pure on purpose: the tests evaluate it on its own.
export function projectGradient(name) {
  let h = 2166136261;
  for (const c of String(name)) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); }
  h >>>= 0;
  const a = h % 360;
  const b = (a + 40 + ((h >>> 9) % 80)) % 360;
  const c = (a + 335 - ((h >>> 5) % 25)) % 360;
  const d = (b + 20) % 360;
  const ang = (h >>> 17) % 360;
  const s1 = 24 + ((h >>> 3) % 14);
  const s2 = 56 + ((h >>> 13) % 16);
  // The bristles: noise stretched along the stroke, grey around the middle so soft-light (PROJECT_BLEND) only lightens
  // and darkens the paint under it. Drawn in a 100-unit box, so it keeps its proportion at 9 px and at 48 px.
  const bristles = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><filter id='b'><feTurbulence type='fractalNoise' baseFrequency='.011 .075' numOctaves='2' seed='${h % 997}'/><feColorMatrix values='.8 .8 .8 0 -.7 .8 .8 .8 0 -.7 .8 .8 .8 0 -.7 0 0 0 0 1'/></filter><rect x='-25' y='-25' width='150' height='150' filter='url(#b)' transform='rotate(${ang} 50 50)'/></svg>`;
  return [
    `url("data:image/svg+xml,${encodeURIComponent(bristles)}") center / 100% 100%`,
    'radial-gradient(circle at 32% 26%,hsl(0 0% 100% / .22),hsl(0 0% 100% / 0) 60%)',
    `linear-gradient(${ang}deg,hsl(${c} 90% 62%),hsl(${a} 95% 58%) ${s1}%,hsl(${b} 90% 52%) ${s2}%,hsl(${d} 88% 58%))`
  ].join(',');
}
// one blend per layer of projectGradient: the bristles tint the paint, the light and the paint are laid as they are
export const PROJECT_BLEND = 'soft-light,normal,normal';

// `big` is the mock-up's .pj.xl: the same circle at 48 px, for the icon card of a project's page (with a picture, `size`).
// A project without a picture is always a small dot (12 px; 9 px with `small` or a `size` of 14 or less, as in headers),
// never a big ball. A bigger `size` only reserves that much room around the dot, so the layout of the caller holds.
// With a picture, `size` is the picture's size (the .project-icon rule of app.css is not a utility, so a size class
// would not win over it).
export function ProjectIcon({ name, className, size, small = false, big = false }) {
  const icon = useStore((s) => s.projectIcons?.[name] ?? null);
  if (!name) return null;
  if (icon) {
    const dims = size ? { width: size, height: size, borderRadius: Math.round(size * 0.3) } : undefined;
    return <img src={icon} alt="" aria-hidden="true" draggable={false} className={cn('project-icon is-image', className)} style={dims} />;
  }
  const px = big ? 48 : small || (size && size <= 14) ? 9 : 12;
  const dot = <span className={cn('pj', (big || !(size > 16)) && className)} data-project={name} aria-hidden="true" style={{ width: px, height: px, background: projectGradient(name), backgroundBlendMode: PROJECT_BLEND }} />;
  return size > 16 && !big ? <span className={cn('inline-grid shrink-0 place-items-center', className)} style={{ width: size, height: size }} aria-hidden="true">{dot}</span> : dot;
}
