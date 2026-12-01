# Changelog

All notable changes to this project will be documented in this file, following [Keep a Changelog](https://keepachangelog.com/) and [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0-rc.3] - 2026-12-01

### Added
- Regression test that the plugin loads from a copy of `src/` with no `node_modules`.

### Changed
- The plugin has no runtime dependencies: `@opencode/plugin` is imported as a type only and is now a devDependency, so installing the plugin adds no packages.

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

## [0.1.0] - Unreleased

### Added
- `complexity-orchestrator` primary agent: splits jobs into small tasks, shows a plan and waits for approval, dispatches each task to a tier, handles escalations with a new approved plan, runs a cleanup task and reports.
- Three worker tiers, `complexity-low`, `complexity-medium` and `complexity-high`, each bound to a model chosen by the user through the plugin option `models` (`provider/model` or `provider/model#variant`).
- Optional plugin options `orchestratorModel`, `remote` (`deny` or `ask` only) and `overrides` (extra instructions per tier).
- Fail-closed "setup needed" mode: a missing or invalid model registers no tiers and a tool-less orchestrator that explains the fix.
- Local-only rule enforced by prompts and by per-tier permissions (network shell commands and web tools denied for low and medium, asked for high).
- Orchestrator remote allowance, on by default: the worker tiers stay local-only, while the orchestrator may run plan-listed remote git and GitHub (`gh`) commands as READ (allowed), WRITE (asked per command) or DESTRUCTIVE (always denied), configured with `orchestratorRemote`.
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
