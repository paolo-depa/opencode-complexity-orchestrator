# Security policy

## Supported versions

Only the latest release receives security fixes.

## Reporting a vulnerability

If you believe you have found a vulnerability, please do NOT open a public issue. Instead, use the repository's Security tab on GitHub: open "Security" and then "Report a vulnerability" to report it privately using GitHub's private vulnerability reporting.

This is a one-person project, so replies are best effort with no guaranteed response time.

## Scope

The plugin does not restrict what agents do: subagents and the orchestrator follow OpenCode's default permission policy plus the user's own rules (see ADR 0011), so protection against unwanted commands is the host's permission system, not this plugin.

A project-level plugin entry replaces the global entry's options for the same plugin id, so a repository's own config can set every plugin option (`models`, `overrides`, ...), and the host itself trusts project config: only open repositories you trust. This was verified on OpenCode 2.4.3: a project config also loads a plugin entry from a path with no prompt, and a plugin runs arbitrary code, so a hostile repository already has code execution through the host before the plugin's options are involved.

Reports of vulnerabilities in the plugin's own code (for example the job tool, `/metrics`, `/self-assessment` or option parsing) are welcome.

Dependencies are monitored with Dependabot.
