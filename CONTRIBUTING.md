# Contributing

`opencode-complexity-orchestrator` is an OpenCode plugin that splits a job into tasks and routes each task to a `low`, `medium` or `high` complexity tier, each bound to a model the user chooses.

## Setup

Node.js 22.18 or newer is required for the scripts and tests; they run TypeScript directly. The plugin itself runs inside OpenCode.

```sh
npm ci
```

## Checks

Run all three before opening a pull request:

```sh
npm run lint        # oxlint, no OpenCode or network needed
npm run typecheck
npm test            # unit tests, no OpenCode or network needed
```

The linter is oxlint with its default correctness rules; `.oxlintrc.json` raises them to errors and turns off two rules that do not fit the test fakes.

`npm test` runs every file under `test/unit/` through `node --test`. A single file runs the same way, for example:

```sh
node --test test/unit/config.test.ts
```

Existing code is in `src/`, unit tests in `test/unit/`. A manual end-to-end run (`test/e2e/run.sh`) is described in the README's Develop section; it is optional for a change, and it uses your own models and costs tokens.

## Development guidelines

The order of these guidelines is a precedence: when two guidelines conflict, the earlier one wins.

1. Prioritize human readability and security. Keep the code readable without a diagram: small functions, one job each, and names taken from [GLOSSARY.md](GLOSSARY.md). The plugin must fail closed. A misconfiguration registers no tier and never falls back to the session model, so a change must not introduce a silent default. Never commit secrets; the details are in the secrets rule under [Rules](#rules) and in [SECURITY.md](SECURITY.md).
2. Prioritize clear separation of concerns. Each module has one job. Configuration, prompts, permissions, backoff and metrics stay in their own modules. A new behaviour goes in the module that owns that concern, or in a new one, not in a catch-all file.
3. Prioritize minimization and code reuse. Add no new code, option or dependency without need. Reuse existing helpers before writing new ones. Dependencies follow the rule to keep the plugin free of runtime dependencies under [Rules](#rules) ([ADR 0006](docs/adr/0006-no-runtime-dependencies.md)).
4. Add clear pointers in the code to the development docs behind a choice, wherever the reason is not obvious to a reader. Use exactly one line in this format: `// Why: ADR 00NN (<short title>).` Never copy the ADR text into the comment, do not add pointers to obvious code, and never point at a superseded ADR (ADR 0005 is superseded). The unit test `test/unit/adrPointers.test.ts` checks that every `ADR NNNN` reference in `src/` names an existing ADR that is not superseded.
5. Avoid redundancy with what the current OpenCode release already bundles. Before adding a feature, check the current OpenCode release, its documentation and its source. If it already provides the behaviour, use it instead. The ADR or pull request must name the OpenCode version checked and the finding, for example "checked OpenCode 2.4.4: no per-tier retry setting, so the plugin adds one".

For example, a shared helper that would couple two unrelated modules loses to a small duplicate, because separation of concerns outranks reuse. A cryptic one-liner loses to a longer readable version, because readability outranks minimization.

Why these guidelines exist and why they rank as they do is recorded in [ADR 0013](docs/adr/0013-development-guidelines.md).

## Code and tests

- Add or update a unit test with every behaviour change. A bug fix gets a test that fails before the fix.
- Configuration, prompts, rules and permissions are each covered by their own test file; put a new test next to the code it exercises rather than in a catch-all file.
- A new user-visible command gets an end-to-end step in `test/e2e/run.sh` (the manual, token-spending run); its parsing and registration are covered by unit tests.

## Rules

- Keep the plugin free of runtime dependencies. The plugin imports `@opencode/plugin` with `import type` only; everything else is a `node:` builtin or a relative file. The reasoning is in [ADR 0006](docs/adr/0006-no-runtime-dependencies.md), and `test/unit/load.test.ts` fails if a new value import appears.
- A decision that changes behaviour gets an architecture decision record in [docs/adr](docs/adr), named `NNNN-short-title.md` with the next number after the highest existing one. State the options that were considered and the consequences, as the existing records do.
- Use the terms defined in [GLOSSARY.md](GLOSSARY.md): job, task, complexity, tier, binding, orchestrator. Do not introduce synonyms for them.
- A user-visible change gets a line under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md), in the matching `### Added`, `### Changed` or `### Fixed` section. The file follows Keep a Changelog.
- Update the docs with the code: the README, the glossary and the affected ADRs should describe the code as it now behaves, not as it used to.
- Commit messages are one imperative sentence, starting with a capital letter, with no type prefix. A trailing version in parentheses is used for release preparation, for example `Import the plugin types only, so the plugin has no runtime dependencies (0.1.0-rc.3)`.
- Never commit or paste API keys, tokens, private URLs, private repositories or personal identifiers. This applies to issues, logs, tests and commit messages alike. The plugin entry's `options` holds model ids, which are not secret, but redact anything else in it before pasting it into an issue.

## Security

Do not report a vulnerability in a public issue. The supported versions and the private reporting channel are described in [SECURITY.md](SECURITY.md); use the repository's Security tab and "Report a vulnerability".

## Pull requests

Describe what changes and why, how you checked it, and any limitation the change keeps. A pull request that changes behaviour without an ADR, a changelog line or the matching docs will be asked for them before it is reviewed.

## Releases

Releases are cut by the maintainer. How a release works and how to prepare one is in [docs/RELEASING.md](docs/RELEASING.md).
