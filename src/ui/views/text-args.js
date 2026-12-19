// Splits a line of command arguments the way a shell would for the common cases: spaces separate arguments unless they
// are inside "double" or 'single' quotes, and the quotes themselves are not part of the argument.
export function splitArgs(text) {
  const tokens = String(text ?? '').match(/(?:[^\s"']|"[^"]*"|'[^']*')+/g) ?? [];
  return tokens.map((tok) => tok.replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => a ?? b));
}
