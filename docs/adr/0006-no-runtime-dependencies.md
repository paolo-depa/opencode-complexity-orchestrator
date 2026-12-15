# No runtime dependencies

Status: accepted.

## Decision

The plugin ships with no runtime dependencies. `src/index.ts` imports `Plugin` from `@opencode/plugin` as a type only (`import type`) and exports a plain object with `satisfies Plugin.Plugin`, so nothing is loaded at runtime. Every other import in `src/` is a `node:` builtin or a relative file. `@opencode/plugin` lives in devDependencies, because the package only needs it to typecheck.

## Why

OpenCode's host supplies its own copy of `@opencode/plugin` and refuses to load a plugin-local copy (no host version recorded, unverified). A user who installs the plugin therefore installs zero dependencies instead of about 270 transitive packages. Those include ones GitHub Dependabot flags (glob, minimatch, cross-spawn) that the plugin never loads.

The OpenCode plugin docs show `export default Plugin.define({...})` as the canonical form, but `Plugin.define` is a value import from `@opencode/plugin` that would reintroduce the runtime dependency this ADR removes; `Plugin.define(x)` merely returns `x`. So the plugin keeps a plain-object default export with a type-only import of the SDK.

## Alternatives rejected

- `overrides` in our package.json: npm honours only the root project's overrides, so they are inert for anyone who installs us.
- Making `@opencode/plugin` a peer dependency: npm 7+ installs peers automatically, giving the same tree unless the peer is optional.
- Waiting for a newer SDK: the newest versions pin the same vulnerable versions.
- `npm audit fix`: changes nothing for these packages.

## Consequences

- A unit test, `test/unit/load.test.ts`, loads the plugin from a copy of `src/` with no `node_modules` and scans every `src` file for value imports that are neither `node:` builtins nor relative, so a future runtime import fails the test.
- If a future SDK needs a runtime import, revisit this decision.
- The development lockfile still contains the vulnerable packages, so Dependabot keeps listing them as development-scoped alerts, which the repository owner may dismiss as not used.
