# Changelog

All notable changes to this project will be documented in this file, following [Keep a Changelog](https://keepachangelog.com/) and [Semantic Versioning](https://semver.org/).

## [1.4.0] - 2026-12-18

### Added
- `maxParallel` also accepts a per-tier object (`{ "global": 4, "low": 2, "medium": 1, "high": 1 }`), enforced by a runtime gate on the `subagent` tool; a full cap retries like a rate limit and ends in a Capacity stop.
- Tier workers are denied the `subagent` action (both the `subagent` tool and Code Mode `agent()`); with caps configured, the orchestrator can no longer dispatch tier agents through `agent()`.

### Changed
- **BREAKING:** the `backoff` option now takes a positive integer in seconds per tier — the first wait and the base of the per-tier ladder — instead of the named levels; the names `short`, `standard` and `long` are deprecated but still accepted and map to bases 3, 5 and 15. A tier with no `backoff` entry now uses OpenCode's own retry, not the `standard` ladder, so existing configurations change behaviour.
- The rate-limit ladder is re-paced on OpenCode's retries: the wait for retry `k` is `min(base × 2^(k−1), 30 s)` — capped at 30 s per retry unless the provider's `Retry-After` is longer — and a longer `Retry-After` is used in full and uncapped, with an up-only jitter of 0 to 20%. The jitter factor, the retries, the retry count and the growth come from OpenCode.
- **BREAKING:** the plugin no longer retries quota errors: a quota failure follows directly to a Quota stop, handled by `onBackoffExpire` (`ask` asks the user, `loop` re-dispatches). Timeouts and unreachable-network errors are left to OpenCode. ADR 0018 records the decision.
- `maxParallel` is now enforced at dispatch time instead of being advice in the prompt. Over-cap dispatches wait through the tier's backoff ladder and can end in a Capacity stop, handled by `onBackoffExpire` like a Quota stop. The default stays no cap.

## [0.1.3] - 2026-12-16

### Added
- A lint check: `npm run lint` runs oxlint over `src/` and `test/`, and CI runs it before the typecheck.
- The `maxEscalations` option: the maximum number of escalations per task before the orchestrator reports it blocked (default 2).
- The `maxParallel` option: a cap on how many independent tasks are dispatched in parallel (default: no cap).
- The `/metrics save [scope] <path>` command: writes the job or session report to a file and confirms in chat.
- The `/iamhere` command: an on-demand, read-only view of where the current job's plan is.

### Changed
- **BREAKING:** the orchestrator's permission rules are now a catch-all deny plus an explicit allowlist (read, glob, grep, webfetch, skill, question, execute, and the two plugin tools), so any other tool, including a third-party code-execution tool, is refused; the `.env` read asks are repeated after the broad read allow because the last matching rule wins. A user who relied on the orchestrator using another tool loses it.
- The `/iamhere` view is now rendered deterministically by the plugin from structured plan data supplied by the orchestrator (new orchestrator-only tool `complexity_iamhere`), instead of being drawn as free-form ASCII art by the orchestrator.
- The rate-limit and quota retry policy is reworked: all three backoff levels are five-step ladders (short 3s/6s/12s/24s/48s, standard 5s/10s/20s/40s/80s, long 15s/30s/60s/120s/240s); every wait is equal-jittered (a uniform random value between 50% and 100% of the step, from a cryptographically random source) and is at least 3 seconds; a `Retry-After` within the level's last wait is honored with up to +20% up-only jitter. ADR 0009 documents the policy and its sources.
- The `/self-assessment` rubric now always requires a `Could not see:` line, writing `Could not see: none` when nothing was unavailable, so the required line is no longer skipped when everything was visible.

## [0.1.2] - 2026-12-08

### Changed
- The `@opencode/plugin` devDependency is bumped to 2.4.5, matching OpenCode 2.4.5 (the 2.4.3 to 2.4.5 API change is additive only).

### Removed
- **BREAKING:** the `orchestratorModel` option is removed. It set the orchestrator agent's model, but OpenCode resolves a session's model from the session's own selection (the model picker), which takes priority over an agent's model, so the option had no effect once the user had picked a model. The orchestrator now always runs on the session's model; to run it on a different model, change the session's model in the picker. The three worker tiers are unaffected. A configuration still containing `orchestratorModel` is now an unknown-option error: delete it.

### Fixed
- Failure classification now recognises the host's `provider.rate-limit` and quota error types (`free-limit`, `budget-limit`, `model-budget-limit`, `go-limit`, `chatgpt-limit`, `chatgpt-workspace-limit`), so a rate-limit or quota dispatch is no longer misclassified as a generic provider error.
- A Quota stop now requires the dispatch to have failed (its background-result arrived with `state="error"`) in addition to the error wording; a completed reply that merely mentions a rate limit or a quota is no longer misread as a Quota stop.

### Documentation
- CONTRIBUTING.md has ranked development guidelines (readability and security, separation of concerns, minimization and reuse, pointers to the dev docs in the code, no redundancy with OpenCode's bundled features), and ADR 0013 records the decision; non-obvious choices in `src/` now carry a one-line `// Why: ADR NNNN` pointer.
- README documents managing the plugin with the OpenCode CLI (`opencode plugin add/list/check/update/remove`), how to disable it, and when a restart is needed; it notes that the project is not affiliated with the OpenCode team; ADR 0006 records why the plugin keeps a plain-object default export instead of the docs' `Plugin.define` form.

## [0.1.1] - 2026-12-07

### Added
- `/self-assessment` command (forms: latest job, `job <n>`, `session [id]`): the orchestrator writes a compact read-only assessment of job splitting, tier fit, tier efficiency, overhead and configuration, from the metrics plus one line per dispatch and a few computed numbers; on an open job it ends with a decision hint at a gate. Nothing is stored.

### Changed
- **BREAKING:** subagents and the orchestrator now behave like vanilla OpenCode agents: the plugin no longer restricts them to local work or to the named files, and registers permission rules only where orchestration needs them (the tiers cannot call the metrics job tool; the orchestrator has no shell and cannot edit, and may call only the three tiers). Their shell, web and file access follow the host defaults and your own permission rules; the human is no longer asked to approve remote actions on the plugin's behalf.
- The plan no longer has a "Remote actions" table; workers do their own network, git and package steps.
- The plugin's agents no longer carry the `ask` rule for versioned skills (`skill *@sha256:*`) that the vanilla `build`, `general` and `explore` agents do not have, so a versioned skill, such as one from an MCP server, no longer asks for approval.
- The worker tiers do not delegate: they carry no `subagent` rules and no delegation text. A live check on OpenCode 2.4.4 showed the host refuses a tier's subagent call at its default nesting depth.
- **BREAKING:** the orchestrator has no shell and cannot edit; it delegates every edit and shell command, including `git status`, tests and builds, to a subagent.
- A re-plan that only splits a task is re-dispatched without asking and listed in the final report; every escalation re-plan and every Quota-stop choice still asks for approval.
- The `/metrics` relay instruction now travels in the posted message, like `/self-assessment`'s rubric, instead of in the orchestrator's system prompt.
- The opt-in debug log keeps only failure records (model failures and retries).

### Removed
- **BREAKING:** the `orchestratorRemote` option and the orchestrator's remote allowance (READ, WRITE and DESTRUCTIVE command classes, credential and web denies, the read guards) are removed; `orchestratorRemote` is now an unknown-option error, so delete it from the plugin entry.
- The local-only rule in the tier and orchestrator prompts is removed.
- Option values, model ids, overrides and report labels are no longer sanitised for control or bidi characters (the `printable` helper and the character checks in option parsing are removed); they are used as given.
- The `test/e2e/toolpath.ts` live check and its fake model `test/e2e/mock-model.ts` are removed; `test/e2e/run.sh` (a manual run with your own models) and the unit tests remain.
- **BREAKING:** the mandatory cleanup dispatch at the end of a job; each worker now deletes the temporary files it created, and the report has no cleanup column.
- The model-catalog polling and the startup validation of bound model ids; a mistyped id now fails at the first dispatch to that tier with the host's own error, and SETUP NEEDED mode is used only for option-format errors.
- **BREAKING:** the `scripts/` reinstall tooling.
- The `setup` and `permission` debug record kinds; the debug log now holds only failure records.

### Documentation
- README documents `/self-assessment`, and ADR 0010 records the decision.
- ADR 0011 records the decision; ADR 0005 is superseded and ADR 0003's local-only part is superseded.

## [0.1.1-rc.2] - 2026-12-04

### Added
- Optional `backoff` plugin option: a per-tier retry ladder (`short`, `standard` or `long`) for rate-limit and quota failures on the worker tiers, applied through OpenCode's session `retry` hook. A missing tier is `standard`; every other error keeps OpenCode's own retry behaviour.
- **Quota stop** handling: a worker dispatch that ends with a rate-limit or quota error after the backoff ladder ran out (or a provider wait longer than the level's last step) is a Quota stop, recognised from the error wording (rate limit, quota, `429`, too many requests, exhausted, insufficient, limit reached); it is not an escalation and not `BLOCKED`. The remaining tasks of the same model (same provider and model id, ignoring variant) are then dispatched one at a time.
- Optional `onBackoffExpire` plugin option: what the orchestrator does after a Quota stop, per tier. `ask` (default) prints a new plan and asks you to wait, stop or scale up; `loop` re-dispatches the same task by itself with no cap on rounds, for unattended runs. A missing tier is `ask`; unknown tiers and values are errors.
- **Warning:** `onBackoffExpire: "loop"` re-dispatches a task whose quota does not clear forever, spending orchestrator tokens and a fresh worker context each round until the run is stopped, and a provider that asks for hours of waiting makes it worse; use it only for unattended runs you can stop, and prefer a longer `backoff` level.
- Quota stop `ask` waits for the dispatches that are still running to report before printing one plan that covers all the stopped tasks together, so the user is asked once and not once per task; the final cleanup task follows its tier's `onBackoffExpire` action like any other task instead of being skipped.
- `/metrics` prints a `Failed: <tier> <n> (quota a, rate-limit b, ...)` note under the table when dispatches failed, broken down by failure class.

### Documentation
- README documents the `backoff` option and the quota backoff behaviour, and ADR 0009 records the decision.
- README documents the `onBackoffExpire` option, the Quota stop behaviour, the cost warning for `loop` mode and the honest limits (recognition tested only against a local 429 mock; options need an OpenCode restart), and ADR 0009 is updated to record the implemented ask-before-scale-up and the per-tier expiry action with the uncapped `loop` decision.

## [0.1.1-rc.1] - 2026-12-04

### Added
- Pull-request CI workflow (typecheck and tests on Node 22.18 and 24).
- `engines` field requiring Node >= 22.18.
- `BLOCKED: command not permitted - <command>` refusal protocol: a shell command refused by a permission rule is reported as a blocked reply, never as an Escalation, and is not re-dispatched to a higher tier.
- Setup-needed mode after three failed model-list reads in a row, with the error `model list unavailable after 3 attempts: <reason>` and recovery on the next successful read; one or two failures leave the registered agents as they are.
- `test/e2e/toolpath.ts` and `test/e2e/mock-model.ts`: an end-to-end check of the real tool path with a fake local model, its own isolated service and a scrubbed environment, with no tokens and no credentials.

### Changed
- Release workflow: only a version with a hyphen is a prerelease (`0.x` is no longer special), and the GitHub Release body is the matching changelog section after the Build ID line.
- Stricter TypeScript flags (`noUnusedLocals`, `noUnusedParameters`, `noImplicitReturns`, `noFallthroughCasesInSwitch`).
- **BREAKING:** the worker tiers now follow OpenCode's default permission rules. The plugin registers no permission rules for them except two structural denies (a tier cannot launch subagents and cannot call the metrics job tool); everything else resolves to the host's default policy plus the user's own permission rules. "Workers work locally only" is enforced by the prompt, not by permissions.
- **BREAKING:** the options `remote` (the per-tier network level) and `allowCommands` (extra worker shell allows) are removed; both are now unknown-option errors. To gate worker shells, add permission rules to your own `opencode.jsonc`.
- **BREAKING:** the orchestrator read class is guarded. With `read: "allow"`, `git fetch`, `git ls-remote` and allowed `gh` reads ask on shape characters (quote, tab, brace, `$`, backtick, newline, or a slash early in a flag) or URL/path-like targets, and `git fetch` with `--prune-tags`/`-P`, `--depth*`, `--shallow*`, `--unshallow` or any colon refspec is denied.
- **BREAKING:** a `gh` read command with a quoted argument now asks.
- The Orchestrator denies `git remote prune`: it prints the remote URL, including any embedded credentials, when it prunes. Use `git fetch --prune` instead; `git fetch` output redacts the URL, while `git remote -v`/`show`/`get-url`/`prune` print it.
- `generate_image` and `generate_video` follow the host default for the worker tiers (allowed); the Orchestrator and the setup-needed agent deny both. The Orchestrator's catch-all stays `allow`, so it still allows `execute` and MCP tools.

### Removed
- The unused `dispatch` and `outcome` debug record kinds, the `replyHead` field and the `replies` behaviour. The debug log now emits only setup, permission-ask and model failure/retry records.
- `telemetry.replies` no longer has any effect; the object forms `{}` and `{ "replies": ... }` are still accepted and ignored, and `true` turns the log on.

### Fixed
- Catalog re-checks no longer overlap, and nothing is scheduled or reloaded after the plugin is disposed.
- The Build ID now covers the whole `src` tree, including `src/metrics` and `src/telemetry` (it previously ignored nested directories).
- The Setup-needed prompt is re-registered when the list of configuration errors changes (it was left stale).
- `scripts/reinstall.ts` removes only the exact files this plugin creates (not any file whose name contains `complexity-`), asks before removing on a terminal (`--yes` skips the prompt), and writes the user's config atomically with a `.bak` backup.
- Corrected a code comment that claimed `git fetch --prune` can only delete remote-tracking refs: with a refspec or `--prune-tags` it can delete local branches and tags, which is why those fetches are now denied.
- The Orchestrator no longer asks for `git fetch origin feature/x` or `git ls-remote origin refs/heads/main`; `git push origin feature/x` asks again (it was denied).

### Security
- Control and bidi characters are replaced in `/metrics` and debug output and rejected in model ids and overrides.
- The worker tiers follow OpenCode's default policy plus the user's own permission rules; local-only is enforced by the prompt, not by permissions (see SECURITY.md).
- The orchestrator read-class shape and target guards close the raw-text obfuscations (`--upload-pack` behind a tab, quote or brace) and the ref-deleting fetches; the orchestrator's credential denies are unchanged.
- A project-level plugin entry replaces the global entry's options for the same plugin id, so a repository config can set every plugin option; only open repositories you trust. "Allow always" saves a project-scoped approval that overrides `ask` rules but never a `deny`.

### Migration
- If you tested an earlier 0.1.1 prerelease build: remove the `remote` and `allowCommands` options from the plugin entry; they are now unknown-option errors and the plugin reports SETUP NEEDED while they are present.
- If you relied on workers being refused commands, add the gates to your own `opencode.jsonc` permission rules (for example `{ "action": "shell", "resource": "*", "effect": "ask" }`); agent rules append to global rules, so they apply to the tiers.

### Documentation
- SECURITY.md, README and ADR 0003 (new 2026-12-04 amendment) now state that the worker tiers follow the host's default permission rules and that local-only is a prompt rule, that the orchestrator's destructive, credential and network actions are denied by best-effort permission patterns (not an absolute guarantee), and that the orchestrator read class is guarded (shape-character, URL and path asks, and the ref-deleting fetch denies); README says the metrics total row is the wall-clock time of the job window; README Quick start recommends a pinned version instead of `@latest`.

## [0.1.0-rc.3] - 2026-12-01

### Added
- Regression test that the plugin loads from a copy of `src/` with no `node_modules`.
- Job metrics: the orchestrator marks each job's start and end with the silent `complexity_job` tool, which only it may call, and the plugin stores only job markers; every number is recomputed from OpenCode's own session records.
- `/metrics` command (latest job, `job <n>`, `session [id]` and `debug [n]`): a Markdown table with a legend and the money and token rules, posted as a message that the orchestrator prints verbatim.
- `/metrics` runs through the server's command API and from clients that execute plugin commands; `opencode run` does not execute it in this build.
- Opt-in `telemetry` option: a capped debug log in the plugin's storage, read with `/metrics debug [n]`.

### Changed
- The plugin has no runtime dependencies: `@opencode/plugin` is imported as a type only and is now a devDependency, so installing the plugin adds no packages.

### Fixed
- Documentation no longer claims that setup problems are written to the server log: the plugin's `console.error` output does not reach OpenCode's log file or its OTLP export.

## [0.1.0-rc.2] - 2026-12-01

### Added
- Orchestrator remote allowance: the three worker tiers stay local-only, while the orchestrator may run remote git and GitHub (`gh`) commands that the approved plan lists with the exact command and the target remote or repository. Commands are classed READ (allowed by default), WRITE (asked at the moment each command runs) and DESTRUCTIVE (always denied and cannot be enabled).
- Option `orchestratorRemote` (`false`, `true` or an object with `read`, `write`, `git`, `github` and `extraCommands`), on by default.

### Changed
- The orchestrator now has a shell restricted to the remote allowance.
- Credential files are unreadable to the plugin agents, and commands that print credentials are denied to the orchestrator.

## [0.1.0-rc.1] - 2026-12-01

Release candidate used to exercise the release workflow before 0.1.0. It contains the same
code as the 0.1.0 entry below.

## [0.1.0] - 2026-12-01

The first release on npm, published with provenance through trusted publishing (no stored token). The code is the same as `0.1.0-rc.3`.

### Added
- `complexity-orchestrator` primary agent: splits jobs into small tasks, shows a plan and waits for approval, dispatches each task to a tier, handles escalations with a new approved plan, runs a cleanup task and reports.
- Three worker tiers, `complexity-low`, `complexity-medium` and `complexity-high`, each bound to a model chosen by the user through the plugin option `models` (`provider/model` or `provider/model#variant`).
- Optional plugin options `orchestratorModel`, `remote` (`deny` or `ask` only) and `overrides` (extra instructions per tier).
- Fail-closed "setup needed" mode: a missing or invalid model registers no tiers and a tool-less orchestrator that explains the fix.
- Local-only rule enforced by prompts and by per-tier permissions (network shell commands and web tools denied for low and medium, asked for high).
- Orchestrator remote allowance, on by default: the worker tiers stay local-only, while the orchestrator may run plan-listed remote git and GitHub (`gh`) commands as READ (allowed), WRITE (asked per command) or DESTRUCTIVE (always denied), configured with `orchestratorRemote`.
- Job metrics: the orchestrator marks each job's start and end with the silent `complexity_job` tool, and the plugin stores only job markers; every number is recomputed from OpenCode's own session records.
- `/metrics` command (latest job, `job <n>`, `session [id]` and `debug [n]`): a Markdown table with a legend and the money and token rules.
- `/metrics` runs through the server's command API and from clients that execute plugin commands; `opencode run` does not execute it in this build.
- Opt-in `telemetry` option: a capped debug log in the plugin's storage, read with `/metrics debug [n]`.
- Escalation protocol: a tier refuses tasks above its complexity instead of attempting them.
- Build ID in the orchestrator description, a hash of the plugin sources.
- `scripts/reinstall.ts` for a clean reinstall with a pass/fail checklist.
- Unit tests and a manual end-to-end test.
- No runtime dependencies.

[Unreleased]: https://github.com/paolo-depa/opencode-complexity-orchestrator/compare/v1.4.0...HEAD
[1.4.0]: https://github.com/paolo-depa/opencode-complexity-orchestrator/releases/tag/v1.4.0
[0.1.3]: https://github.com/paolo-depa/opencode-complexity-orchestrator/releases/tag/v0.1.3
[0.1.2]: https://github.com/paolo-depa/opencode-complexity-orchestrator/releases/tag/v0.1.2
[0.1.1]: https://github.com/paolo-depa/opencode-complexity-orchestrator/releases/tag/v0.1.1
[0.1.1-rc.2]: https://github.com/paolo-depa/opencode-complexity-orchestrator/releases/tag/v0.1.1-rc.2
[0.1.1-rc.1]: https://github.com/paolo-depa/opencode-complexity-orchestrator/releases/tag/v0.1.1-rc.1
[0.1.0-rc.3]: https://github.com/paolo-depa/opencode-complexity-orchestrator/releases/tag/v0.1.0-rc.3
[0.1.0-rc.2]: https://github.com/paolo-depa/opencode-complexity-orchestrator/releases/tag/v0.1.0-rc.2
[0.1.0-rc.1]: https://github.com/paolo-depa/opencode-complexity-orchestrator/releases/tag/v0.1.0-rc.1
[0.1.0]: https://github.com/paolo-depa/opencode-complexity-orchestrator/releases/tag/v0.1.0
