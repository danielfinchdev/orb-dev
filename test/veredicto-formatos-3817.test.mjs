// The verdict of a verification is read through markdown and emoji; an echoed brief is not a verdict; a failing one wins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verdictOf } from '../src/domain/tasks/verdict.mjs';

const OK = 'correcto'; const KO = 'con fallos'; const NONE = 'sin veredicto claro';
const TABLE = [
  ['VEREDICTO: CORRECTO', OK],
  ['**VEREDICTO:** CORRECTO', OK],
  ['**VEREDICTO**: CORRECTO', OK],
  ['VEREDICTO: **CORRECTO**', OK],
  ['VEREDICTO: ✅ CORRECTO', OK],
  ['veredicto: `seguro`', OK],
  ['_VEREDICTO_: SEGURO', OK],
  ['VEREDICTO: ❌ CON FALLOS', KO],
  ['**VEREDICTO:** **CON RIESGOS**', KO],
  ['VEREDICTO: CORRECTO o CON FALLOS.', NONE],
  ['VEREDICTO: CON FALLOS o CORRECTO.', NONE],
  ['VEREDICTO: SEGURO o CON RIESGOS', NONE],
  ['VEREDICTO: CON RIESGOS o SEGURO', NONE],
  ['Termina con VEREDICTO: CORRECTO o CON FALLOS.\n\nVEREDICTO: CORRECTO', OK],
  ['VEREDICTO: CORRECTO o CON FALLOS.\nVEREDICTO: CON FALLOS\n- uno', KO],
  ['VEREDICTO: CORRECTO\nluego\nVEREDICTO: CON FALLOS', KO],
  ['VEREDICTO: CON FALLOS\nluego\nVEREDICTO: CORRECTO', KO],
  ['Todo bien, es correcto y seguro', NONE],
  ['', NONE],
];
for (const [text, want] of TABLE) test(`3.8.17 verdict: ${JSON.stringify(text).slice(0, 60)} -> ${want}`, () => assert.equal(verdictOf(text), want));
const MORE = [
  ['VEREDICTO:\nCON FALLOS\n\n> VEREDICTO: CORRECTO', KO],
  ['> VEREDICTO: CORRECTO', NONE],
  ['Antes dijo VEREDICTO: CORRECTO. Ahora: VEREDICTO: CON FALLOS', KO],
  ['VEREDICTO: CORRECTO, aunque CON FALLOS', KO],
  ['No puedo dar VEREDICTO: CORRECTO', NONE],
  ['VEREDICTO:\nCORRECTO', OK],
  ['VEREDICTO:\n\n> CORRECTO', NONE],
  ['- VEREDICTO: "CORRECTO"', OK],
  ['1. **VEREDICTO:** [CORRECTO]', OK],
  ['VEREDICTO: CORRECTO\rVEREDICTO: CON RIESGOS', KO],
  ['VEREDICTO: CORRECTO o VEREDICTO: CON FALLOS', KO],
  ['VEREDICTO:   «  SEGURO  »', OK],
  ['Dice VEREDICTO: CORRECTO', NONE],
  ['VERDICT: CORRECT', NONE],
];
for (const [text, want] of MORE) test(`3.8.17 verdict (strict): ${JSON.stringify(text).slice(0, 60)} -> ${want}`, () => assert.equal(verdictOf(text), want));

import { reviewedDoneOf } from '../src/domain/notes/announce.mjs';
test('3.8.17 verdict: the announcement of a reviewed task reads the same strict verdict', () => {
  const board = { task: () => ({ status: 'done' }) };
  const of = (result) => reviewedDoneOf(board, { review_of: 1, result });
  assert.ok(of('VEREDICTO: CORRECTO'));
  assert.equal(of('No puedo dar VEREDICTO: CORRECTO'), null);
  assert.equal(of('VEREDICTO: CORRECTO, aunque CON FALLOS'), null);
  assert.equal(of('> VEREDICTO: CORRECTO'), null);
});
