// Orb's helmet drawn flat, on a pixel grid: the mark that sits next to the home greeting in the themes without the
// animated robot, where a shaded 3D head would clash with a flat interface. Same character, fewer pixels: the antenna
// with the dot of the wordmark, the two ear caps, the dark visor and the two eyes.
const W = 16;
const H = 14;
const BODY = [[7, 2, 2, 1], [4, 3, 8, 1], [3, 4, 10, 1], [2, 5, 12, 7], [3, 12, 10, 1], [4, 13, 8, 1], [0, 7, 2, 3], [14, 7, 2, 3]];
const EYES = [[5, 7, 2, 3], [9, 7, 2, 3]];
const rects = (list) => list.map(([x, y, w, h]) => <rect key={`${x}-${y}`} x={x} y={y} width={w} height={h} />);

// cell: the size of one pixel of the drawing, in CSS pixels. Whole numbers keep every edge sharp.
export function OrbHelmet({ cell = 3, className }) {
  return (
    <svg className={className} width={W * cell} height={H * cell} viewBox={`0 0 ${W} ${H}`} shapeRendering="crispEdges" aria-hidden="true" focusable="false" data-testid="orb-helmet">
      <rect className="orb-helmet-dot" x="7" y="0" width="2" height="2" />
      <g className="orb-helmet-body">{rects(BODY)}</g>
      <rect className="orb-helmet-visor" x="4" y="6" width="8" height="5" />
      <g className="orb-helmet-eyes">{rects(EYES)}</g>
    </svg>
  );
}
