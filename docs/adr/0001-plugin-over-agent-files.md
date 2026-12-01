# Deliver as a plugin that registers agents from options, not as agent files

Users bind models to tiers through plugin options in `opencode.jsonc`, and the plugin registers the orchestrator and tiers in memory. We chose this over shipping Markdown agent files with an installer because the user never edits generated files, an upgrade is a version change, and a bad configuration can be detected and reported (see ADR 0003).

Considered options: a repo of Markdown templates plus a script that fills in the models. It needs no plugin API and is easier to read, but the installed files drift from the repo and every upgrade is manual.

Consequences: the plugin only works on OpenCode V2. In-memory agents are harder to tweak by hand, so there is an `overrides` option for per-tier extra instructions.
