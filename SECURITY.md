# Security policy

## Supported versions

Only the latest release receives security fixes.

## Reporting a vulnerability

If you believe you have found a vulnerability, please do NOT open a public issue. Instead, use the repository's Security tab on GitHub: open "Security" and then "Report a vulnerability" to report it privately using GitHub's private vulnerability reporting.

This is a one-person project, so replies are best effort with no guaranteed response time.

## Scope

The plugin's central safety goal is that the orchestrator's remote access stays within its remote allowance: reads are allowed, writes need the user's approval for each command, and destructive, credential and other network actions are denied by permission patterns. Those patterns are best-effort text filters on the command, not a sandbox; for writes, the human approval prompt is the final guard.

The worker tiers register no permission rules of their own, except two structural denies (they cannot launch subagents and cannot call the metrics job tool). They follow OpenCode's default policy plus the user's own permission rules: a worker can do whatever an ordinary OpenCode agent can do in that project, including network commands and edits of `.git/**`, unless the user's own rules ask or deny them. "Workers work locally only" is therefore enforced by the prompt (each tier is told never to touch anything remote and to answer `BLOCKED` when a task would need it), not by permissions. If a worker is refused a command by a user rule, it stops that step and replies `BLOCKED: command not permitted - <command>`; the orchestrator does not re-dispatch it to a higher tier.

A project-level plugin entry replaces the global entry's options for the same plugin id, so a repository's own config can set every plugin option (`models`, `overrides`, `orchestratorRemote`, ...), and the host itself trusts project config: only open repositories you trust. This was verified on OpenCode 2.4.3: a project config also loads a plugin entry from a path with no prompt, and a plugin runs arbitrary code, so a hostile repository already has code execution through the host before the plugin's options are involved.

Known limitations of the orchestrator's remote allowance: its read class (`git fetch`, `git ls-remote` and read-only `gh` commands) is allowed without prompting and is not scoped to a target, so it can reach any remote named on the command line. With `read: "allow"` the read class asks when the command text contains a shape character (a quote, tab, brace, `$`, backtick or newline), when a flag has a slash early in its name (the host's view of a backslash in a flag), or when the target looks like a URL or a path; a branch or path argument with a slash (`git fetch origin feature/x`) is ordinary and does not ask. It denies `git fetch` with `--prune-tags`/`-P`, `--depth*`, `--shallow*`, `--unshallow` or any colon refspec (so `git fetch origin main:main` and `git fetch <url>` are denied), and `git push origin feature/x` is a write and asks (it used to be denied). A `gh` read command with a quoted argument asks. A local path without a leading `.`, `/` or `~` and a short-flag cluster like `-qvP` are still not caught. The target repository restriction for the other classes is enforced by the prompt only.

Git output can leak a remote URL that has embedded credentials: `git remote -v`, `git remote show`, `git remote get-url` and `git remote prune` print it, so the orchestrator denies them (`git remote prune` is denied because it prints the URL when it prunes; use `git fetch --prune` instead). `git fetch` output redacts the URL (verified live 2026-12-03).

Choosing "Allow always" on an approval prompt makes OpenCode save a permanent, project-scoped allow rule. It never overrides a `deny` (the orchestrator's credential and destructive-git denies stay denied), but it does override `ask` rules, so a guard implemented as an ask protects only until the user saves such an approval; a `deny` is the only absolute protection. Saved approvals persist for the project and can be reviewed and removed in the host's permission settings.

Reports of ways to make a write or destructive command run without approval, ways to make credentials leak, or ways to make the orchestrator act outside its remote allowance are welcome.

Dependencies are monitored with Dependabot.
