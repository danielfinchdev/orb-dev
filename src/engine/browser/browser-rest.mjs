// Whether one of the agents' pages has to be drawn. A page nobody watches costs as much processor as a watched one, so
// it is shown only while somebody needs it:
//   shown    drawn: while it is in use (hold) or needed() says so (watched, recorded);
//   hidden   not drawn, its scripts still run: between the uses of a turn;
//   asleep   suspended (suspendable() says so): nothing runs until the next use.
// Resting waits for a grace period (an agent chains calls); waking is immediate, and ready() resolves once the page can
// be used (a hidden page never answers a capture).
export const REST_GRACE_MS = 2000;

// apply(level) → Promise: puts the page in that state. Changes are applied one after another, in order.
export function createRest({ apply, needed = () => false, suspendable = () => false, graceMs = REST_GRACE_MS, log = () => {} }) {
  let holds = 0; let level = 'shown'; let done = Promise.resolve(); let timer = null; let gone = false;
  const wanted = () => (holds > 0 || needed() ? 'shown' : suspendable() ? 'asleep' : 'hidden');
  const stop = () => { clearTimeout(timer); timer = null; };
  function set(next) {
    if (next === level) return;
    level = next;
    // A change that failed leaves the state unknown (null), so the next one is asked for again.
    done = done.then(() => (gone ? null : apply(next))).catch((error) => { if (level === next) level = null; if (!gone) log(`navegador del agente: reposo: ${error.message}`); });
  }
  function update() {
    if (gone) return;
    const next = wanted();
    if (next === 'shown' || level !== 'shown') { stop(); set(next); return; }
    if (!timer) { timer = setTimeout(() => { timer = null; set(wanted()); }, graceMs); timer.unref?.(); }
  }
  return {
    get level() { return level; },
    // One more use in flight: the page is shown until the function returned is called.
    hold() {
      holds++; stop(); update();
      let open = true;
      return () => { if (!open) return; open = false; holds--; update(); };
    },
    ready: () => done,
    update,
    dispose() { gone = true; stop(); }
  };
}
