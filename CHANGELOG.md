# Changelog

All notable changes to this project will be documented in this file, following [Keep a Changelog](https://keepachangelog.com/) and [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed
- Release workflow: only a version with a hyphen is a prerelease (`0.x` is no longer special), and the GitHub Release body is the matching changelog section after the Build ID line.

## [0.1.0-rc.3] - 2026-12-01

### Added
- Regression test that the plugin loads from a copy of `src/` with no `node_modules`.
- Job metrics: the orchestrator marks each job's start and end with the silent `complexity_job` tool, which only it may call, and the plugin stores only job markers; every number is recomputed from OpenCode's own session records.
- `/metrics` command (latest job, `job <n>`, `session [id]` and `debug [n]`): a Markdown table with a legend and the money and token rules, posted as a message that the orchestrator prints verbatim.
- `/metrics` runs through the server's command API and from clients that execute plugin commands; `opencode run` does not execute it in this build.
- Opt-in `telemetry` option: a capped debug log in the plugin's storage, read with `/metrics debug [n]` (dispatch and outcome records are not emitted yet).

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
- Opt-in `telemetry` option: a capped debug log in the plugin's storage, read with `/metrics debug [n]` (dispatch and outcome records are not emitted yet).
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
