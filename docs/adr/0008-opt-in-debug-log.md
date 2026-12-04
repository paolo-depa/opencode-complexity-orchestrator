# Keep an opt-in, allowlisted debug log in the plugin's own storage

The plugin option `telemetry` is off by default; `true` or `{ "replies": true }` turns on a ring of at most 500 small records in the plugin's storage, read with `/metrics debug [n]`. Every record is rebuilt from a per-kind allowlist: setup (build id, version, option-error keys only, unknown model ids and rule counts per tier), permission prompts (action class only) and model failures and retries (error class and status). It never holds prompts, file contents, credentials or command text.

OpenCode's own telemetry, over OTLP/HTTP, exports logs and traces but no metrics. Its spans carry, per model call, the agent name, model, tokens and cost, but no parent session id, escalation reason, matched permission rule or plugin build, so they cannot answer why-questions. Plugins get no tracer or logger. Writing to the server log through `console` never arrives, and a file on disk would raise privacy and rotation problems.

Considered options: relying on OpenCode's OTLP telemetry (it cannot answer why-questions, above); writing to the server log via `console` (never arrives); a file on disk (privacy and rotation); always on (rejected, it is opt-in).

Consequences: records contain only allowlisted fields and are capped at 500; `replies: true` would add the first 200 characters of an `ESCALATE` or `BLOCKED` reply, but the dispatch and outcome record builders are not wired in this release, so dispatch and outcome records are not emitted yet and `replies` has no visible effect.

## Amendment 2026-12-03

This section supersedes the `replies` part of the Consequences above, which is kept as history.

- The unused `dispatch` and `outcome` record kinds, the `replyHead` field and the `replies` behaviour were removed. The record kinds now are setup, permission asks and model failures and retries.
- `telemetry: true` turns the log on. The object forms `{}` and `{ "replies": ... }` are still accepted for backward compatibility, but `replies` is ignored.
- For shell permission asks the record now also stores `program` (the first word of the command only, kept only when it matches `^[A-Za-z0-9._+-]{1,32}$` with no path separator, otherwise the literal `other`; never the arguments or the full command) and `tier` when it can be derived. Limitation: the host's `permission.asked` event does not carry the agent today, so `tier` is normally omitted. These fields exist to tune `allowCommands` and the allow-list from data.
- The privacy property is unchanged: every record is rebuilt from a per-kind allowlist; it never holds prompts, file contents, credentials or command text.
