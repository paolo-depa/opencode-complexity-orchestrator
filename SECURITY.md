# Security policy

## Supported versions

Only the latest release receives security fixes.

## Reporting a vulnerability

If you believe you have found a vulnerability, please do NOT open a public issue. Instead, use the repository's Security tab on GitHub: open "Security" and then "Report a vulnerability" to report it privately using GitHub's private vulnerability reporting.

This is a one-person project, so replies are best effort with no guaranteed response time.

## Scope

The plugin's central safety properties are (1) the worker tiers are local-only and (2) the orchestrator's remote access is limited to its remote allowance: reads are allowed, writes need the user's approval for each command, and destructive actions are never allowed.

The shell denylist that backs the local-only rule is documented in the README as best effort. Running a command through an interpreter (for example `python -c`) can bypass it, so such bypasses of the denylist alone are known limitations.

Two more known limitations apply to the orchestrator's remote allowance: the target repository restriction is enforced by the prompt only, and choosing "Allow always" on an approval prompt saves a permanent allow.

Reports of ways to make a write or destructive command run without approval, ways to make credentials leak, ways to make a worker tier act remotely, or ways to run with broader permissions than configured are welcome.

Dependencies are monitored with Dependabot.
