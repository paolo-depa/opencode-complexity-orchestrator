# Contributing

`opencode-complexity-orchestrator` is an OpenCode plugin that splits a job into tasks and routes each task to a `low`, `medium` or `high` complexity tier, each bound to a model the user chooses.

## Setup

Node.js 22.18 or newer is required for the scripts and tests; they run TypeScript directly. The plugin itself runs inside OpenCode.

```sh
npm ci
```

## Checks

Run both before opening a pull request:

```sh
npm test            # unit tests, no OpenCode or network needed
npm run typecheck
```

`npm test` runs every file under `test/unit/` through `node --test`. A single file runs the same way, for example:

```sh
node --test test/unit/config.test.ts
```

Existing code is in `src/`, unit tests in `test/unit/`. A live permission check (`node test/e2e/permissions.ts`) and a manual end-to-end run (`test/e2e/run.sh`) are described in the README's Develop section; both are optional for a change, and the end-to-end run uses your own models and costs tokens.

## Code and tests

- Add or update a unit test with every behaviour change. A bug fix gets a test that fails before the fix.
- Configuration, prompts, rules and permissions are each covered by their own test file; put a new test next to the code it exercises rather than in a catch-all file.
- Keep the code readable without a diagram: small functions, one job each, and names taken from the glossary.
- The plugin must fail closed. A misconfiguration registers no tier and never falls back to the session model, so a change must not introduce a silent default.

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
