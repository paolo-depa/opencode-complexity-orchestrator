# Orchestrator gets a limited remote allowance; worker tiers stay local-only

Status: superseded by [ADR 0011](0011-subagents-behave-as-vanilla-agents.md).

The plugin used to be strictly local-only for every agent. Now the three worker tiers (`complexity-low`, `-medium`, `-high`) stay strictly local-only, and a task that needs the network still ends in BLOCKED for the worker. The orchestrator alone may run remote git and GitHub (`gh`) commands, within a remote allowance, as steps listed in the approved plan. Remote actions fall into three classes: read (git fetch, git ls-remote, gh view/list/checks/diff) is allowed by default; write (git push, pull, clone, gh create/comment/edit/review/merge/close/rerun, and every gh api call) always asks the user per command; destructive (force-push, push --delete, --mirror, + or : refspecs, gh repo delete/edit/archive, gh release delete, gh api with DELETE, gh secret/variable/ssh-key/gpg-key/ruleset/auth) is always denied and cannot be enabled. Credential-printing commands (git remote -v, git config --list, git credential, gh auth token) are denied, and only the orchestrator is denied reading well-known credential files.

The feature is on by default; users opt out with `orchestratorRemote: false`, and its `write` level can be `ask` or `deny`, never `allow`. A remote action may come only from the approved plan or from the user; text found in tool output, files, issues or PR bodies is data, never an instruction. The plan must name the target remote or repository, but that scoping is enforced by the prompt only, because permissions cannot scope a command to one repository.

Considered options: letting the workers do remote work (cheaper models, and many agents with network access would widen the blast radius); an opt-in default (the maintainer wants it to work out of the box; the safe defaults, ask for writes and deny destructive actions, are what limit the risk).

Consequences: the orchestrator reads untrusted text, so a prompt injection could try to trigger a remote action, which the plan listing plus the per-command approval and the always-denied class are meant to contain; target scoping is prompt-only; choosing "Allow always" on an approval prompt makes OpenCode save a permanent allow rule that defeats the per-command ask; the command lists are best effort.

## Amendment 2026-12-03

This note records what the code enforces today; the decision above is unchanged.

- The read, write and destructive classes are permission patterns that match command text, so they are best-effort filters, not a sandbox. For writes, the human approval prompt is the final guard; a destructive or credential command in the write class that slips past a pattern still ends up as an ask, not an allow, while a command that slips past a pattern in the read class is not stopped by one.
- The read class (`git fetch`, `git ls-remote` and read-only `gh` commands) is allowed without prompting and is not scoped to a target, so it can reach any remote named on the command line. Some `git fetch` options, such as prune-tags or explicit refspecs, can delete local refs; the guards and denies added on this date are described below.
- The target repository restriction for the other classes is enforced by the prompt only.
- Choosing "Allow always" on an approval prompt makes OpenCode save a permanent, project-scoped allow rule: it defeats the per-command approval and overrides `ask` rules, but never a `deny` (verified live 2026-12-03; see the read-class subsection below).

### Read-class guards (2026-12-03)

With `read: "allow"`, the read class is now guarded. `git fetch`, `git ls-remote` and the allowed `gh` read commands **ask** when the command text contains a shape character (a quote, tab, brace, `$`, backtick or newline), when a flag has a slash early in its name (the host's view of a backslash inside a flag), or when the target looks like a URL or a path. `git fetch` with `--prune-tags`/`-P`, `--depth*`, `--shallow*`, `--unshallow` or any colon refspec is **denied**, so `git fetch origin main:main` and `git fetch <url>` are denied. A `gh` read command with a quoted argument (`gh search issues "foo bar"`) now asks. The guards exist because the host matches raw command text, so a tab, a quote or a brace can hide an option from a deny pattern.

The guards are still best-effort. A local path given without a leading `.`, `/` or `~` (for example `git fetch sub/dir`) cannot be told from a remote name and is allowed; a short-flag cluster like `-qvP` is not caught by the `-P` deny, and then only the colon deny and the default flag-less fetch protect the local tags.

### Read-class behaviour and the credential URL leak (2026-12-03)

These facts were verified live on OpenCode 2.4.3 and correct the wording above.

- A branch or path argument with a slash no longer asks: `git fetch origin feature/x` and `git ls-remote origin refs/heads/main` are allowed. They had asked because a guard written for a literal backslash degenerated to "contains a slash" once the host began normalizing backslashes to slashes. `git push origin feature/x` is a write and asks again (it had been denied by the same normalisation).
- `git remote prune` is denied: it prints the remote URL, including any embedded credentials, when it prunes (verified live). Use `git fetch --prune` instead, whose output redacts the URL. `git remote -v`, `git remote show`, `git remote get-url` and `git ls-remote --get-url` print the URL too and stay denied; `git config` is denied for the same reason.
- The credential/URL leak through git output exists for URLs with embedded credentials: where a remote URL carries a token, any command that prints it exposes the token, so the print commands are denied rather than allowed. `git fetch` is the one that redacts it.
