# Translating Orb

Orb speaks Spanish (Spain) and English. Adding another interface language takes one folder of texts and two small lines of
code. Spanish is the reference: every other language has exactly the same keys.

## How the texts are organised

- `src/shared/locales/es.mjs` imports the Spanish texts, one file per area in `src/shared/locales/es/` (`chat.mjs`,
  `settings.mjs`, `tasks.mjs`, …). Each file is `export default { 'area.key': 'Text', … }`.
- `src/shared/locales/en.mjs` and `src/shared/locales/en/` do the same for English. Use them as your template.
- A text may hold placeholders such as `{n}` or `{name}`. Keep them exactly as they are; only move them to where your
  language needs them.

## Add a language

1. Copy `src/shared/locales/en.mjs` to `src/shared/locales/<code>.mjs` (for example `fr.mjs`) and `src/shared/locales/en/` to
   `src/shared/locales/<code>/`. Fix the import paths at the top of the new file, then translate the values (never the keys).
2. Add the language to `LANGUAGES` in `src/shared/i18n-core.mjs`, with its name written in that language:
   `fr: 'Français'`. It then appears in Settings, and the configuration accepts it.
3. Add `import fr from './locales/fr.mjs'; registerLocale('fr', fr);` to `src/shared/i18n.mjs` (the engine needs every
   language synchronously). The interface window finds `locales/<code>.mjs` by itself and loads it only when chosen.
4. Add the language to `test/i18n.test.mjs` next to English (same keys, same placeholders, no leftovers of another
   language) and run it:

   ```
   node --test --test-reporter=dot test/i18n.test.mjs
   ```

A missing key falls back to Spanish, and a key missing everywhere shows the key itself, so an unfinished translation never
breaks the app. The test is what makes it complete.

## Style: plain language

Orb is also for people who do not program. Write for them (see [`WRITING-GUIDE.md`](WRITING-GUIDE.md)):

- Short sentences. Say what happens and what the person can do next.
- Avoid jargon. Prefer "separate copy" to "worktree" and "saved changes" to "commit"; if a technical word is needed, say it
  once with a short explanation, in brackets.
- Keep names of features, buttons and agents (Claude Code, Codex…) as they are written in the interface.
- Be consistent: the same word for the same thing everywhere.
- Do not translate file names, commands, code or keys.

Send your translation as a pull request ([`CONTRIBUTING.md`](../CONTRIBUTING.md)); a native speaker's review is the best
test.
