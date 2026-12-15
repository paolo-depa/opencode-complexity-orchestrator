# Keep an opt-in, allowlisted debug log in the plugin's own storage

Status: narrowed by [ADR 0012](0012-delegation-rules-and-lean-startup.md): the log keeps only failure records.

## Decision

The plugin option `telemetry` is off by default. `true` turns on a ring of at most 500 small records in the plugin's storage, read with `/metrics debug [n]`. Every record is rebuilt from a per-kind allowlist. The record kinds are model failures and retries only: error class and status, plus the attempt for retries. The log never holds prompts, file contents, credentials or command text.

## Why

OpenCode's own telemetry, over OTLP/HTTP, exports logs and traces but no metrics (no host version recorded, unverified). Its spans carry, per model call, the agent name, model, tokens and cost, but no parent session id, escalation reason, matched permission rule or plugin build, so they cannot answer why-questions. Plugins get no tracer or logger: writing to the server log through `console` never arrives, and a file on disk would raise privacy and rotation problems.

## Alternatives rejected

- Relying on OpenCode's OTLP telemetry: it cannot answer why-questions (above).
- Writing to the server log via `console`: never arrives.
- A file on disk: privacy and rotation.
- Always on: rejected, it is opt-in.

## Consequences

- Records contain only allowlisted fields and are capped at 500.
- The `dispatch` and `outcome` record kinds, the `replyHead` field and the `replies` behaviour were removed (amendment 2026-12-03). `telemetry: true` turns the log on, and the object forms `{}` and `{ "replies": ... }` are still accepted for backward compatibility, with `replies` ignored.
- The privacy property is unchanged: every record is rebuilt from a per-kind allowlist and never holds prompts, file contents, credentials or command text.
