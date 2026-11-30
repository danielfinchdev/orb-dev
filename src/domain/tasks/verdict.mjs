// The verdict a verification (a Task Review or the coordinator's read-only check) leaves in its result.
// The first verdict line wins, so a later mention of the other word in the list of findings changes nothing.
const GOOD = /VEREDICTO:\s*(?:CORRECTO|SEGURO)\b/i;
const BAD = /VEREDICTO:\s*CON (?:FALLOS|RIESGOS)\b/i;

// → 'correcto' | 'con fallos' | 'sin veredicto claro'
export function verdictOf(result) {
  const text = String(result ?? '');
  const good = text.search(GOOD); const bad = text.search(BAD);
  if (good < 0 && bad < 0) return 'sin veredicto claro';
  return bad < 0 || (good >= 0 && good < bad) ? 'correcto' : 'con fallos';
}

// A verification is a read-only task that was asked for a verdict (every Task Review, or a brief that says
// «VEREDICTO:»). A writing task whose text only mentions the words is not one.
export function isVerification(task) {
  return Boolean(task?.readonly && (task.review_of != null || /VEREDICTO\s*:/i.test(task.description ?? '')));
}
