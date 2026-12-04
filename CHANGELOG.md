# Changelog

All notable changes to this project will be documented in this file, following [Keep a Changelog](https://keepachangelog.com/) and [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- Pull-request CI workflow (typecheck and tests on Node 22.18 and 24).
- `engines` field requiring Node >= 22.18.
- `allowCommands` option: a list of command patterns that worker tiers may run without asking (for example `["npm test", "node --test *"]`). It is accepted from the global and the project config; entries whose first word is a shell, interpreter or launcher, control characters, a leading `*` or `?`, empty entries, more than 50 entries or entries longer than 200 characters are rejected, and guards, network and credential rules still win.
- Worker shell allow-list: the tiers' shell is now `shell * ask` plus a short list of read-mostly local commands; every other command asks.
- `edit` rules for protected paths in the worker tiers: `.git/**` is denied; `.opencode/**`, `opencode.json*`, the global opencode config, `.gitmodules` and shell rc files ask (`edit` covers `write`, `edit` and `patch` on a real 2.4.3 host, and the `.git/**` deny applies; verified live 2026-12-03).
- `BLOCKED: command not permitted - <command>` refusal protocol: a refused shell command is reported as a blocked reply, never as an Escalation, and is not re-dispatched to a higher tier.
- Shell permission-ask debug records now also store `program` (the first word of the command only, kept only when it is a plain name, otherwise `other`; never the arguments or full command) and `tier` when derivable. The host's `permission.asked` event does not carry the agent today, so `tier` is normally omitted. They exist to tune `allowCommands` and the allow-list from data.
- Setup-needed mode after three failed model-list reads in a row, with the error `model list unavailable after 3 attempts: <reason>` and recovery on the next successful read; one or two failures leave the registered agents as they are.
- `test/e2e/toolpath.ts` and `test/e2e/mock-model.ts`: an end-to-end check of the real tool path with a fake local model, its own isolated service and a scrubbed environment, with no tokens and no credentials.

### Changed
- Release workflow: only a version with a hyphen is a prerelease (`0.x` is no longer special), and the GitHub Release body is the matching changelog section after the Build ID line.
- Stricter TypeScript flags (`noUnusedLocals`, `noUnusedParameters`, `noImplicitReturns`, `noFallthroughCasesInSwitch`).
- **BREAKING (minor version bump):** worker shell commands outside the allow-list now ask instead of running silently. Test runners, build tools, interpreters, `sed`, `awk` and `git apply` ask; `rm` is allowed with path guards and `git add` is allowed.
- **BREAKING:** package-install commands (`npm install`, `pip install`, ...) always ask, whatever the tier's `remote` level is.
- **BREAKING:** the orchestrator read class is guarded. With `read: "allow"`, `git fetch`, `git ls-remote` and allowed `gh` reads ask on shape characters (quote, tab, brace, `$`, backtick, newline, or a slash early in a flag) or URL/path-like targets, and `git fetch` with `--prune-tags`/`-P`, `--depth*`, `--shallow*`, `--unshallow` or any colon refspec is denied.
- **BREAKING:** a `gh` read command with a quoted argument now asks.
- The Orchestrator denies `git remote prune`: it prints the remote URL, including any embedded credentials, when it prunes. Use `git fetch --prune` instead; `git fetch` output redacts the URL, while `git remote -v`/`show`/`get-url`/`prune` print it.
- Worker tiers ask for `$'…'` and `$"…"`, a slash followed by a newline, `./.` in `rm`/`cp`/`mv`/`touch`/`mkdir` operands and after `>`, a dot next to a quote, brace or comma in those operands, and a `$` after a redirect. Credential denies also match one-slash spellings, which slightly over-blocks names such as `./ssh-notes` and `.sshd_config`.
- Worker tiers ask for any action the rule list does not name (MCP tools, future host actions) and for `external_directory`; `generate_image` and `generate_video` follow the tier's `remote` level (denied for low and medium, asked for high), while the Orchestrator and the setup-needed agent deny both. The Orchestrator's catch-all stays `allow`, so it still allows `execute` and MCP tools.
- **BREAKING-ish:** worker tiers now set `external_directory` to `ask`, so `cd ..` and paths outside the project ask. The host does not emit `cd` as a shell command, so this is not a shell rule; `cd` inside the project is not prompted.

### Removed
- The unused `dispatch` and `outcome` debug record kinds, the `replyHead` field and the `replies` behaviour. The debug log now emits only setup, permission-ask and model failure/retry records.
- `telemetry.replies` no longer has any effect; the object forms `{}` and `{ "replies": ... }` are still accepted and ignored, and `true` turns the log on.

### Fixed
- Catalog re-checks no longer overlap, and nothing is scheduled or reloaded after the plugin is disposed.
- The Build ID now covers the whole `src` tree, including `src/metrics` and `src/telemetry` (it previously ignored nested directories).
- The Setup-needed prompt is re-registered when the list of configuration errors changes (it was left stale).
- `scripts/reinstall.ts` removes only the exact files this plugin creates (not any file whose name contains `complexity-`), asks before removing on a terminal (`--yes` skips the prompt), and writes the user's config atomically with a `.bak` backup.
- Corrected a code comment that claimed `git fetch --prune` can only delete remote-tracking refs: with a refspec or `--prune-tags` it can delete local branches and tags, which is why those fetches are now denied.
- Tier commands with a path argument no longer ask (`cat src/index.ts`, `echo a/b`, `ls -la src/x`, `git add src/index.ts`, `mkdir -p build/out`): the backslash shape guard matched every `/`, because the host rewrites every backslash to a slash before matching.
- The Orchestrator no longer asks for `git fetch origin feature/x` or `git ls-remote origin refs/heads/main`; `git push origin feature/x` asks again (it was denied).

### Security
- Control and bidi characters are replaced in `/metrics` and debug output and rejected in model ids and overrides.
- The worker shell is an allow-list with a human gate for unknown commands, not a sandbox (see the residual limits in SECURITY.md).
- `edit` of `.git/**` is denied so a worker cannot plant hooks or config that the orchestrator's git later runs.
- The read-class shape and target guards close the raw-text obfuscations (`--upload-pack` behind a tab, quote or brace) and the ref-deleting fetches.
- A project-level `allowCommands` is a trust decision: that repository's own config can run the listed commands without a prompt.
- Verified live on OpenCode 2.4.3: a project-level plugin entry replaces the global entry's options for the same plugin id, so a repository config can set every plugin option; and "Allow always" saves a project-scoped approval that overrides `ask` rules but never a `deny`.

### Migration
- Commands that used to run silently now ask. Add the ones you want to run without a prompt (for example `npm test`, `npm run typecheck`, `node --test *`) to `allowCommands` in your **user** config, and answer "once" on the other prompts. A project-level `allowCommands` lets that repository's config run those commands without a prompt, so only open repositories you trust.

### Documentation
- SECURITY.md, README and ADRs 0003 and 0005 now state that destructive, credential and network actions are denied by best-effort permission patterns (not an absolute guarantee), that the worker shell is an allow-list with best-effort guards rather than a sandbox, and that the orchestrator read class is guarded (shape-character, URL and path asks, and the ref-deleting fetch denies); README says the metrics total row is the wall-clock time of the job window; README Quick start recommends a pinned version instead of `@latest`.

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

[Unreleased]: https://github.com/paolo-depa/opencode-complexity-orchestrator/compare/v0.1.0...HEAD
[0.1.0-rc.3]: https://github.com/paolo-depa/opencode-complexity-orchestrator/releases/tag/v0.1.0-rc.3
[0.1.0-rc.2]: https://github.com/paolo-depa/opencode-complexity-orchestrator/releases/tag/v0.1.0-rc.2
[0.1.0-rc.1]: https://github.com/paolo-depa/opencode-complexity-orchestrator/releases/tag/v0.1.0-rc.1
[0.1.0]: https://github.com/paolo-depa/opencode-complexity-orchestrator/releases/tag/v0.1.0
