# Contributing to Orb

Thanks for your interest. Bug reports, ideas and pull requests are welcome.

- **Bugs and ideas:** open an [issue](https://github.com/danielfinchdev/orb-dev/issues/new/choose) with the template that fits.
- **Security problems:** do not open an issue; follow [`SECURITY.md`](SECURITY.md).
- **Conduct:** see [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).

## Setting up

The README has the prerequisites and the commands to run Orb from source
([Run it from source](README.md#run-it-from-source-for-development)). The code is laid out in
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

Run the tests of the area you touched, for example `node --test test/guard*.test.mjs`, and `npm test` before opening
a pull request.

## Good first issues

Look for the [`good first issue`](https://github.com/danielfinchdev/orb-dev/labels/good%20first%20issue) label. Good
places to start: a clearer UI text in plain language (see [`docs/WRITING-GUIDE.md`](docs/WRITING-GUIDE.md)), a new
interface language ([`docs/TRANSLATING.md`](docs/TRANSLATING.md)), an accessibility fix, or a test for behaviour that has
none. Ask in the issue before starting something big; the [`ROADMAP.md`](ROADMAP.md) shows where the project is going.

## Pull requests

- Keep each pull request focused on one change.
- Use [Conventional Commits](https://www.conventionalcommits.org/) in English: `type(scope): subject`, in the
  imperative and lowercase (`feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `perf`, `build`, `ci`).
- Code comments, documentation, issues and pull requests are written in English. The app's interface texts are Spanish
  (with English translations); follow the style guide in [`docs/WRITING-GUIDE.md`](docs/WRITING-GUIDE.md).
- Add or update tests for behaviour you change, and add a line to the top of [`docs/CHANGELOG.md`](docs/CHANGELOG.md)
  for user-visible changes.

By contributing you agree that your work is released under the [MIT License](LICENSE).
