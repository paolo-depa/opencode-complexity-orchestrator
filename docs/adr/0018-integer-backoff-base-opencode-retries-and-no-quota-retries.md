# Integer backoff base, OpenCode's retries and jitter, and no quota retries

Status: accepted. Supersedes the default, the string levels, the ladder waits, the jitter and the Retry-After rules of [ADR 0009](0009-reactive-quota-backoff.md), including its quota retries. The quota stop flow and `onBackoffExpire` of ADR 0009 still apply.

## Decision

The plugin option `backoff` takes, per worker tier, either a positive integer `base` in seconds or one of the deprecated names `short` (3), `standard` (5) and `long` (15). The base is the first wait and the base of the ladder. A tier with no `backoff` entry uses OpenCode's own retry, and the plugin makes no decision for it.

The plugin registers OpenCode's session `retry` hook. For a worker tier with a `backoff` entry, and only for a rate-limit (HTTP 429) failure that OpenCode has already decided to retry (`event.decision.retry === true`), the plugin sets the delay of retry `k` (`k` = 1 for the first retry) to:

- `min(base × 2^(k−1), 30 s)`, multiplied by OpenCode's jitter factor;
- the jitter factor is derived from the delay OpenCode computed for the same retry: `k = event.attempt − 1`, `nominal = min(2000 ms × 2^(k−1), 10000 ms)`, `factor = event.decision.delay / nominal`. The factor is accepted only when `event.decision.delay` is finite and positive, the ratio lies in [0.8 − 0.001, 1.2 + 0.001], and the delay was not set by a Retry-After;
- otherwise the factor is the plugin's own draw `0.8 + 0.4·u` from `globalThis.crypto`.

Retries, the growth of the ladder and the retry limit (10 retries per step) are OpenCode's. The plugin never turns a `retry:false` decision into a retry, and it does not stop a retry on its own count.

When the provider sends `Retry-After` and it is longer than the plugin's wait, the delay is `max(wait, RA × (1 + 0.2·u))`: the Retry-After is used in full and uncapped, with up-only jitter of 0 to 20% drawn from the plugin's own random source. It is never shorter than the server's wait.

Timeouts and unreachable-network errors are left to OpenCode.

Quota errors are not retried by the plugin. OpenCode does not retry them by default, and the plugin only re-paces retries that OpenCode decided to make. A quota stop, and what follows it, is handled by `onBackoffExpire` as in ADR 0009.

## Why

OpenCode's model-call retry is not configurable, so a per-tier setting has to come from the hook. Its schedule already has the shape the plugin needs: exponential growth from 2 s, a 10 s cap per gap, 10 retries and a ±20% jitter. Taking the retry count and the jitter from OpenCode keeps one source of randomness and one retry budget, and the plugin only changes how long each tier waits.

Quota errors are non-retryable on purpose in OpenCode (`ai/src/schema/errors.ts`). A quota that OpenCode refuses to retry is usually a hard limit (a Go or free plan limit of one hour or five hours), and waiting for it in the plugin only holds a worker for hours. The plugin cannot see the headers or codes OpenCode uses to decide, so it should not override that decision.

The tier's base is an integer because the three named levels were only three points on a fixed ladder. An integer gives each tier its own first wait, and the 30 s cap keeps a long quota wait bounded for every base.

## Alternatives rejected

- Scaled OpenCode schedule (B): the plugin would use OpenCode's gap shape scaled by the base, with a cap of 5 × base, so the wait for retry k is `min(base × 2^(k−1), 5 × base)`. For base 3 that is 3, 6, 12, 15, 15, 15, 15, 15, 15, 15 s. Its cap follows the base (15 s for base 3, 75 s for base 15), so a larger base does not give a larger ceiling. The user chose the plugin-computed ladder with the 30 s cap (A) instead, which gives 3, 6, 12, 24, 30, 30, 30, 30, 30, 30 s for base 3 (nominal, before the jitter factor).
- Keeping plugin quota retries through the hook (C.2): the hook cannot flip `retry:false` to `retry:true` without losing the jitter derivation, since OpenCode gives no `delay` when it does not retry. It would also retry a `provider.go-active` refusal and a one-hour `Retry-After` (for example `provider.free-limit`, `provider.go-active`, 3600 s in the OpenCode tests), and the uncapped Retry-After would hold a worker for that hour on each of the 10 attempts. It would also override `x-should-retry: false`.
- Retrying quota by wording or status (C.3): the plugin sees only `type`, `status`, `message` and `retryAfterMs`, not the codes or headers. `provider.quota` with status 429 also covers permanent texts such as "insufficient balance" and "package has expired", so the subset cannot be told apart by `type` alone, and copying OpenCode's classifier into the plugin would drift as OpenCode and providers change their wording.
- Plain `max(wait, RA)` with no jitter for the Retry-After path: exact parity with OpenCode, but workers that received the same reset time would wake together and hit the 429 again. Symmetric ±20% jitter is also rejected, since it can retry before the server's minimum.

## Consequences

- Existing configurations change behaviour. Quota errors are no longer retried by the plugin, so a transient quota-style 429 fails at once and the user is asked (`ask`) or the task is re-dispatched (`loop`).
- The old levels map to the new waits: `short` is base 3, `standard` is base 5, `long` is base 15. The 30 s cap shortens the late waits of `long`, which were 120 s and 240 s, and the ladder now runs OpenCode's 10 retries instead of the plugin's 5. The nominal cumulative wait after 10 retries is 181 s for base 1, 225 s for base 3, 245 s for base 5 and 285 s for base 15 (before the jitter factor). Totals are therefore longer than under the old ladders, which stopped after 5 retries.
- A hard quota error in `loop` mode gets no wait before the re-dispatch, so the orchestrator must not assume the plugin has waited. This is a prompt and documentation follow-up, not a code change in this record.
- The jitter derivation needs `event.decision.delay` in the hook event. If it is missing, out of range, or set by a Retry-After, the plugin uses its own draw, so the only effect is a different random number in [0.8, 1.2], never a wrong bound.
- The derivation copies OpenCode's constants (2000 ms base, factor 2, 10000 ms gap cap, 0.8 to 1.2 jitter). The clone pins `effect` 4.1.0, but the installed copy is 4.0.0-beta.65, so the jitter derivation is unverified on the installed runtime. Any change to those constants makes the range check reject events and the plugin falls back to its own draw.
- A Retry-After of hours is used in full. Whether OpenCode's UI and its scheduled-retry event handle such delays was not verified.
- Each single wait is at most 30 × 1.2 = 36 s after jitter (the factor is at most 1.2).

## Sources

- OpenCode commit `5265bc86e05ebfcf82bfa3df7de109c1eada282d` on branch `dev`. Paths are relative to the repository's `packages/` directory. The retry path, read at that commit:
  - `packages/core/src/model-retry.ts`: the schedule (`Schedule.min` of exponential 2 s and spaced 10 s, `Schedule.recurs(10)`, `Schedule.jittered`) and the Retry-After handling (`RETRY_AFTER_MAX`, `modifyDelay`);
  - `packages/core/src/session/runner/retry.ts`: the hook call, the event shape (`attempt`, `decision`) and the `retry:false` case without a `delay`;
  - `packages/core/src/session/runner/step.ts`: which failures reach the retry decision;
  - `packages/core/src/session/runner/llm.ts`: the retry state for each step;
  - `packages/ai/src/schema/errors.ts`: `RateLimit` and `QuotaExceeded` retry defaults and `x-should-retry`.
- Effect's `Schedule.js` (exponential factor 2, `jittered` multiplying by 0.8 to 1.2) was read at effect 4.1.0, the version the clone pins; the installed 4.0.0-beta.65 has the same formulas.
- The plugin's earlier sources (AWS, Anthropic, OpenAI and DeepSeek guidance) are background for ADR 0009 and no longer define the ladder or the jitter.
