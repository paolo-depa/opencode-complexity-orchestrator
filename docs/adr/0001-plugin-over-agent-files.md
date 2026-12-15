# Deliver as a plugin that registers agents from options, not as agent files

Status: accepted.

## Decision

Deliver the orchestrator and the tiers as an OpenCode plugin, not as agent files. Users bind models to tiers through plugin options in `opencode.jsonc`. The plugin registers the orchestrator and the tiers in memory.

## Why

The user never edits generated files. An upgrade is a version change. A bad configuration can be detected and reported (see [ADR 0003](0003-escalation-and-local-only-enforcement.md)).

## Alternatives rejected

- A repo of Markdown agent templates plus a script that fills in the models: it needs no plugin API and is easier to read, but the installed files drift from the repo and every upgrade is manual.

## Consequences

- The plugin only works on OpenCode V2; no exact host version was recorded for this (unverified).
- In-memory agents are harder to tweak by hand, so there is an `overrides` option for per-tier extra instructions.
