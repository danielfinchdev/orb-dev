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
