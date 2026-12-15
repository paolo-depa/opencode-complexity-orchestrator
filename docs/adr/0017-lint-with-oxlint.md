# Lint with oxlint, because typescript-eslint does not accept the pinned TypeScript

Status: accepted.

## Decision

The repository lints `src/` and `test/` with oxlint. `.oxlintrc.json` raises the `correctness` category to `error`; the test override turns off `require-yield` (the fakes return pending async generators on purpose) and `unicorn/no-useless-fallback-in-spread`. `npm run lint` runs it locally, and both GitHub workflows run it after `npm ci`, before the typecheck. oxlint is a devDependency only: it is not in `files`, so the published package and its runtime dependency graph are unchanged.

## Why

The repository pins TypeScript 7.0.2, and typescript-eslint 8.76 does not accept it: its peer range is `>=4.8.4 <6.1.0`. Type-aware ESLint would force a TypeScript downgrade in a repository whose strict typecheck is the main safety net. oxlint parses TypeScript itself, needs no parser configuration or peer, and finishes in milliseconds, so it adds a check without slowing the existing loop.

## Alternatives rejected

- ESLint plus typescript-eslint: the conventional choice, but incompatible with the pinned TypeScript unless TypeScript is held below 6.1.
- Biome: also lints, but bundles formatting, which would rewrite every file in an unrelated change.
- No linter: `tsc` catches type errors, not mistakes such as a generator without `yield` or an ambiguous `new Array(n)`.

## Consequences

- The lint is not type-aware, so rules such as `no-floating-promises` are unavailable; the promise plugin stays off.
- New oxlint releases can add correctness rules, so a dependency bump can introduce errors; Dependabot pull requests show that.
- A contributor runs `npm run lint` in addition to the existing checks. A rule that does not fit the code is turned off at the site or in the test override, with a short reason.
