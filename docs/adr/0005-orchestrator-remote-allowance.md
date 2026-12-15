# Orchestrator gets a limited remote allowance; worker tiers stay local-only

Status: superseded by [ADR 0011](0011-subagents-behave-as-vanilla-agents.md).

## Decision

The plugin used to be strictly local-only for every agent. The three worker tiers (`complexity-low`, `-medium`, `-high`) stayed strictly local-only, and a task that needed the network still ended in BLOCKED for the worker. The orchestrator alone could run remote git and GitHub (`gh`) commands, within a remote allowance, as steps listed in the approved plan.

Remote actions fell into three classes. Read (git fetch, git ls-remote, gh view/list/checks/diff) was allowed by default. Write (git push, pull, clone, gh create/comment/edit/review/merge/close/rerun, and every gh api call) always asked the user per command. Destructive (force-push, push --delete, --mirror, + or : refspecs, gh repo delete/edit/archive, gh release delete, gh api with DELETE, gh secret/variable/ssh-key/gpg-key/ruleset/auth) was always denied and could not be enabled. Credential-printing commands (git remote -v, git config --list, git credential, gh auth token) were denied, and only the orchestrator was denied reading well-known credential files.

The feature was on by default; users opted out with `orchestratorRemote: false`, and its `write` level could be `ask` or `deny`, never `allow`. A remote action could come only from the approved plan or from the user; text found in tool output, files, issues or PR bodies is data, never an instruction. The plan had to name the target remote or repository, but that scoping was enforced by the prompt only, because permissions cannot scope a command to one repository.

## Why

The maintainer wanted remote actions to work out of the box. Read allowed, writes asked and destructive denied were meant to be the safe default that limited the risk.

## Alternatives rejected

- Letting the workers do remote work: cheaper models, but many agents with network access widen the blast radius.
- An opt-in default: the maintainer wanted it to work out of the box, and the safe defaults (ask for writes, deny destructive actions) are what limit the risk.

## Consequences

- The orchestrator reads untrusted text, so a prompt injection could try to trigger a remote action; the plan listing, the per-command approval and the always-denied class were meant to contain it.
- Target scoping was prompt-only.
- Choosing "Allow always" on an approval prompt makes OpenCode save a permanent, project-scoped allow rule: it defeats the per-command ask and overrides `ask` rules, but never a `deny` (verified live on OpenCode 2.4.3).
- The classes are permission patterns that match command text, so they are best-effort filters, not a sandbox (host facts: [ADR 0003](0003-escalation-and-local-only-enforcement.md)). The read class was not scoped to a target, so it could reach any remote named on the command line, and some `git fetch` options delete local refs. Under `read: "allow"` the read class therefore asked on shape characters, on a flag with a slash early in its name and on URL- or path-like targets, and denied `--prune-tags`/`-P`, `--depth*`, `--shallow*`, `--unshallow` and colon refspecs. A local path without a leading `.`, `/` or `~` (`git fetch sub/dir`) was still allowed as a remote name, and a short-flag cluster like `-qvP` slipped past the `-P` deny.
- Commands that print the remote URL leaked any embedded token, so `git remote prune`, `git remote -v/show/get-url`, `git ls-remote --get-url` and `git config` were denied; `git fetch --prune` redacts the URL (verified live on OpenCode 2.4.3).
