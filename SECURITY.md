# Security policy

## Supported versions

Only the latest release receives security fixes.

## Reporting a vulnerability

If you believe you have found a vulnerability, please do NOT open a public issue. Instead, use the repository's Security tab on GitHub: open "Security" and then "Report a vulnerability" to report it privately using GitHub's private vulnerability reporting.

This is a one-person project, so replies are best effort with no guaranteed response time.

## Scope

The plugin's central safety property is the local-only rule: workers must not use the network or change remote state.

The shell denylist that backs this rule is documented in the README as best effort. Running a command through an interpreter (for example `python -c`) can bypass it, so such bypasses of the denylist alone are known limitations.

Reports of other ways around the local-only rule, ways to make a tier run with broader permissions than configured, or ways to make the plugin leak configuration are welcome.

Dependencies are monitored with Dependabot.
