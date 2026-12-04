// Orb's helmet drawn flat: the mark that sits next to the home greeting in the themes without the animated robot, where
// a shaded 3D head would clash with a flat interface. The same character in a few plain shapes: the light shell, the two
// ear caps, the dark visor with its two eyes, and the antenna carrying the dot of the wordmark. Colours come from the
// theme (app.css, .orb-helmet-*).
const W = 48;
const H = 46;

// size: the height in CSS pixels.
export function OrbHelmet({ size = 42, className }) {
  return (
    <svg className={className} width={Math.round((size * W) / H)} height={size} viewBox={`0 0 ${W} ${H}`} aria-hidden="true" focusable="false" data-testid="orb-helmet">
      <g className="orb-helmet-ears">
        <rect x="22.6" y="6" width="2.8" height="6" />
        <rect x="1" y="21.5" width="8" height="13" rx="4" />
        <rect x="39" y="21.5" width="8" height="13" rx="4" />
      </g>
      <circle className="orb-helmet-dot" cx="24" cy="4.6" r="3.6" />
      <rect className="orb-helmet-shell" x="5" y="10.5" width="38" height="33" rx="15" />
      <rect className="orb-helmet-visor" x="10" y="19.5" width="28" height="17" rx="8.5" />
      <g className="orb-helmet-eyes">
        <ellipse cx="18.2" cy="28" rx="3.1" ry="3.9" />
        <ellipse cx="29.8" cy="28" rx="3.1" ry="3.9" />
      </g>
    </svg>
  );
}
