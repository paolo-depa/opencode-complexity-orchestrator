# No runtime dependencies

The plugin ships with no runtime dependencies. `src/index.ts` imports `Plugin` from `@opencode/plugin` as a type only (`import type`) and exports a plain object with `satisfies Plugin.Plugin`, so nothing is loaded at runtime. `Plugin.define(x)` merely returns `x`; OpenCode's host supplies its own copy of `@opencode/plugin` and refuses to load a plugin-local copy, so the package only needs the SDK to typecheck and it lives in devDependencies. Every other import in `src/` is a `node:` builtin or a relative file.

The result: a user who installs the plugin installs zero dependencies instead of about 270 transitive packages, including ones GitHub Dependabot flags (glob, minimatch, cross-spawn) that the plugin never loads.

Considered options: `overrides` in our package.json (npm honours only the root project's overrides, so they are inert for anyone who installs us); making `@opencode/plugin` a peer dependency (npm 7+ installs peers automatically, giving the same tree unless the peer is optional); waiting for a newer SDK (the newest versions pin the same vulnerable versions); `npm audit fix` (changes nothing for these packages).

Consequences: a unit test, `test/unit/load.test.ts`, loads the plugin from a copy of `src/` with no `node_modules` and scans every `src` file for value imports that are neither `node:` builtins nor relative, so a future runtime import fails the test; if a future SDK needs one, revisit this decision. The development lockfile still contains the vulnerable packages, so Dependabot keeps listing them as development-scoped alerts, which the repository owner may dismiss as not used.
