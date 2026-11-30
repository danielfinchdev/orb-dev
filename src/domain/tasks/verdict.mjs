// The verdict a verification (a Task Review or the coordinator's read-only check) leaves in its result.
// A verdict is a «VEREDICTO:» line whose answer is one of the two words, with the markdown around it (**, _, `) and emoji
// ignored. A line that lists both options is the brief echoed back, not an answer. When real verdicts disagree, the failing one wins.
const MARKS = /[*_`\p{Extended_Pictographic}️‍]/gu;
const LABEL = /VEREDICTO\s*:[ \t]*([^\n]*)/gi;
const GOOD = /^(?:CORRECTO|SEGURO)\b/i;
const BAD = /^CON (?:FALLOS|RIESGOS)\b/i;
const ECHO_GOOD_FIRST = /^(?:CORRECTO|SEGURO)\s*(?:o|or|\/|\|)\s*CON (?:FALLOS|RIESGOS)\b/i;
const ECHO_BAD_FIRST = /^CON (?:FALLOS|RIESGOS)\s*(?:o|or|\/|\|)\s*(?:CORRECTO|SEGURO)\b/i;

// → 'correcto' | 'con fallos' | 'sin veredicto claro'
export function verdictOf(result) {
  const text = String(result ?? '').replace(MARKS, '');
  let good = false; let bad = false;
  for (const m of text.matchAll(LABEL)) {
    const answer = m[1].trim();
    if (ECHO_GOOD_FIRST.test(answer) || ECHO_BAD_FIRST.test(answer)) continue;
    if (BAD.test(answer)) bad = true;
    else if (GOOD.test(answer)) good = true;
  }
  return bad ? 'con fallos' : good ? 'correcto' : 'sin veredicto claro';
}

// A verification is a read-only task that was asked for a verdict (every Task Review, or a brief that says
// «VEREDICTO:»). A writing task whose text only mentions the words is not one.
export function isVerification(task) {
  return Boolean(task?.readonly && (task.review_of != null || /VEREDICTO\s*:/i.test(task.description ?? '')));
}
