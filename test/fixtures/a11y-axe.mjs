// Pure helpers of the accessibility pass (test/accesibilidad-391.e2e.mjs), kept apart so they are tested without a browser.

// WCAG 2.0/2.1 A and AA plus 2.2 AA (target size, focus not obscured). axe has no «best practice» rule here on purpose:
// those are advice, not conformance.
export const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

export const BLOCKING = new Set(['serious', 'critical']);

// results: [{ view, mode, violations: [{ id, impact, help, nodes: [{ target, html, why }] }] }] → the blocking ones, flat
export function blocking(results) {
  return results.flatMap((r) => r.violations.filter((v) => BLOCKING.has(v.impact)).map((v) => ({ view: r.view, mode: r.mode, ...v })));
}

// A readable report: one line per view and mode, then each violation with its first nodes.
export function summarize(results, { all = false, nodes = 3 } = {}) {
  const lines = [];
  for (const r of results) {
    const list = r.violations.filter((v) => all || BLOCKING.has(v.impact));
    lines.push(`${r.mode.padEnd(14)} ${r.view.padEnd(22)} ${list.length ? `${list.length} violation(s)` : 'ok'}`);
    for (const v of list) {
      lines.push(`    [${v.impact}] ${v.id}: ${v.help} (${v.nodes.length} node(s))`);
      for (const x of v.nodes.slice(0, nodes)) lines.push(`        ${x.target}  ${x.html}${x.why ? `  -> ${x.why}` : ''}`);
    }
  }
  return { text: lines.join('\n'), blocking: blocking(results).length };
}
