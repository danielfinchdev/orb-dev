// The verdict a verification (a Task Review or the coordinator's read-only check) leaves in its result.
// A verdict is a «VEREDICTO:» label whose answer is one of the two words, with the markdown around it (**, _, `), quotes,
// brackets and emoji ignored; the answer may sit on the next line. Only a label that opens its line (after a list, heading
// or bracket mark) can say «correct», and never from a quoted («>») line; a «CON FALLOS / CON RIESGOS» in any answer is
// a failure wherever the label stands. A line that lists both options is the brief echoed back, not an answer.
const MARKS = /[*_`\p{Extended_Pictographic}️‍]/gu;
const LABEL = /VEREDICTO\s*:/gi;
const GOOD = /^(?:CORRECTO|SEGURO)\b/i;
const BAD_ANYWHERE = /\bCON (?:FALLOS|RIESGOS)\b/i;
const ECHO_GOOD_FIRST = /^(?:CORRECTO|SEGURO)\s*(?:o|or|\/|\|)\s*CON (?:FALLOS|RIESGOS)\b/i;
const ECHO_BAD_FIRST = /^CON (?:FALLOS|RIESGOS)\s*(?:o|or|\/|\|)\s*(?:CORRECTO|SEGURO)\b/i;
const DANGLING_OR = /(?:\b(?:o|or)|[/|])\s*$/i;
const OPENING = /^(?:[-+•·#[\](){}"'“”«»]|\d+[.)])*$/;
const LEAD = /^[\s"'“”«»[\](){}:>.,;–—-]+/;

const clean = (s) => s.replace(LEAD, '').replace(/\s+/g, ' ').trim();

// → 'correcto' | 'con fallos' | 'sin veredicto claro'
export function verdictOf(result) {
  const text = String(result ?? '').replace(MARKS, '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  let good = false; let bad = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const labels = [...line.matchAll(LABEL)];
    for (let k = 0; k < labels.length; k++) {
      const at = labels[k].index;
      const end = at + labels[k][0].length;
      const next = labels[k + 1]?.index ?? line.length;
      let raw = line.slice(end, next);
      let quoted = false;
      // the answer on the next lines, up to a blank line or another label
      if (!clean(raw) && k === labels.length - 1) {
        for (let j = i + 1; j < lines.length && j <= i + 3; j++) {
          if (!lines[j].trim()) continue;
          if (LABEL.test(lines[j])) { LABEL.lastIndex = 0; break; }
          quoted = lines[j].trimStart().startsWith('>');
          raw = lines[j];
          break;
        }
      }
      const answer = clean(raw);
      if (!answer) continue;
      if (ECHO_GOOD_FIRST.test(answer) || ECHO_BAD_FIRST.test(answer)) continue;
      if (next < line.length && DANGLING_OR.test(raw.trim())) continue; // «CORRECTO o VEREDICTO: CON FALLOS»: the brief again
      if (BAD_ANYWHERE.test(answer)) { bad = true; continue; }
      const prefix = line.slice(0, at);
      const opens = OPENING.test(prefix.replace(/[>\s]/g, ''));
      if (opens && !prefix.includes('>') && !quoted && k === 0 && GOOD.test(answer)) good = true;
    }
  }
  return bad ? 'con fallos' : good ? 'correcto' : 'sin veredicto claro';
}

// A verification is a read-only task that was asked for a verdict (every Task Review, or a brief that says
// «VEREDICTO:»). A writing task whose text only mentions the words is not one.
export function isVerification(task) {
  return Boolean(task?.readonly && (task.review_of != null || /VEREDICTO\s*:/i.test(task.description ?? '')));
}
