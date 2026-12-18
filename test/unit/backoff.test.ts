import { test } from "node:test"
import assert from "node:assert/strict"
import { BACKOFF_LEVELS, CAPACITY_RETRIES, backoffBase, capacityWait, isBackoffLevel, retryDecision } from "../../src/backoff.ts"
import type { BackoffLevel, RetryDecision, RetryInput } from "../../src/backoff.ts"

/** A rate-limit retry that OpenCode decided to make, optionally with its own delay or a Retry-After. */
function rateLimited(
  attempt: number,
  options: { readonly retryAfterMs?: number; readonly delay?: number; readonly retry?: boolean } = {},
): RetryInput {
  return {
    error: {
      type: "rate_limit",
      status: 429,
      ...(options.retryAfterMs === undefined ? {} : { retryAfterMs: options.retryAfterMs }),
    },
    attempt,
    decision: {
      retry: options.retry ?? true,
      ...(options.delay === undefined ? {} : { delay: options.delay }),
    },
  }
}

/** Calls retryDecision with runtime garbage the type system would normally reject. */
function loose(input: unknown, level: unknown = 3, random: unknown = () => 0.5): unknown {
  return retryDecision(input as RetryInput, level as BackoffLevel, random as () => number)
}

/** A random source that returns the given values in order, one per call. */
function sequence(...values: number[]): () => number {
  const queue = [...values]
  return () => (queue.length === 0 ? 0.5 : (queue.shift() as number))
}

/** Asserts the decision is a retry and returns its delay. */
function delayOf(decision: RetryDecision | undefined): number {
  assert.ok(decision !== undefined && decision.retry, `expected a retry decision, got ${JSON.stringify(decision)}`)
  return (decision as { readonly retry: true; readonly delay: number }).delay
}

const forbidden = (): number => {
  throw new Error("the random source must not be drawn here")
}

// ---- levels -------------------------------------------------------------------------------------------------

test("the deprecated names map to 3, 5 and 15", () => {
  assert.deepEqual([...BACKOFF_LEVELS], ["short", "standard", "long"])
  assert.equal(backoffBase("short"), 3)
  assert.equal(backoffBase("standard"), 5)
  assert.equal(backoffBase("long"), 15)
})

test("an integer level is its own base", () => {
  assert.equal(backoffBase(1), 1)
  assert.equal(backoffBase(40), 40)
})

test("isBackoffLevel accepts positive integers and the deprecated names, and rejects everything else", () => {
  for (const level of [...BACKOFF_LEVELS, 1, 3, 15, 60]) assert.equal(isBackoffLevel(level), true, String(level))
  for (const level of [0, -1, 1.5, Number.NaN, "medium", "", "3", undefined, null, {}]) {
    assert.equal(isBackoffLevel(level), false, String(level))
    assert.equal(backoffBase(level), undefined, String(level))
  }
})

test("a deprecated name behaves exactly as its integer base", () => {
  const cases: Array<[string, number]> = [
    ["short", 3],
    ["standard", 5],
    ["long", 15],
  ]
  for (const [name, base] of cases) {
    for (let attempt = 2; attempt <= 12; attempt++) {
      for (const random of [0, 0.5, 1]) {
        const input = rateLimited(attempt, { delay: 1 })
        assert.deepEqual(
          retryDecision(input, name as BackoffLevel, () => random),
          retryDecision(input, base, () => random),
          `${name} at attempt ${attempt}, random ${random}`,
        )
      }
    }
  }
})

// ---- integer base ladder ------------------------------------------------------------------------------------

for (const base of [1, 3, 5, 15, 40]) {
  test(`base ${base}: retries 1..10 wait min(${base} x 2^(k-1), 30 s) at factors 0.8 and 1.2`, () => {
    for (let k = 1; k <= 10; k++) {
      const attempt = k + 1
      const nominal = Math.min(base * 1_000 * 2 ** (k - 1), 30_000)
      // No decision.delay, so the plugin's own draw applies: random 0 is factor 0.8, random 1 is factor 1.2.
      assert.deepEqual(retryDecision(rateLimited(attempt), base, () => 0), {
        retry: true,
        delay: Math.round(nominal * 0.8),
      }, `base ${base}, retry ${k}, factor 0.8`)
      assert.deepEqual(retryDecision(rateLimited(attempt), base, () => 1), {
        retry: true,
        delay: Math.round(nominal * 1.2),
      }, `base ${base}, retry ${k}, factor 1.2`)
    }
  })
}

test("the first retry waits the base times the jitter factor", () => {
  assert.deepEqual(retryDecision(rateLimited(2), 15, () => 0.5), { retry: true, delay: 15_000 })
  assert.deepEqual(retryDecision(rateLimited(2), 30, () => 0), { retry: true, delay: 24_000 })
})

test("the nominal wait is capped at 30 s from retry 2 onwards for base 15", () => {
  // Retry 1 is 15 s before the cap applies: 12 000 ms at factor 0.8.
  assert.equal(delayOf(retryDecision(rateLimited(2), 15, () => 0)), 12_000)
  for (let attempt = 3; attempt <= 11; attempt++) {
    assert.equal(delayOf(retryDecision(rateLimited(attempt), 15, () => 0)), 24_000, `attempt ${attempt} low`)
    assert.equal(delayOf(retryDecision(rateLimited(attempt), 15, () => 1)), 36_000, `attempt ${attempt} high`)
  }
})

test("the plugin does not limit the number of retries: attempt 11 is still paced", () => {
  assert.deepEqual(retryDecision(rateLimited(11), 3, () => 0.5), { retry: true, delay: 30_000 })
  assert.deepEqual(retryDecision(rateLimited(25), 3, () => 0.5), { retry: true, delay: 30_000 })
})

// ---- OpenCode's delay as the jitter factor ------------------------------------------------------------------

test("OpenCode's own delay supplies the factor when it is in range, without drawing", () => {
  // Retry 1: OpenCode's nominal gap is 2 000 ms. A delay of 1 600 ms is factor 0.8, of 2 000 ms factor 1.
  assert.deepEqual(retryDecision(rateLimited(2, { delay: 1_600 }), 30, forbidden), { retry: true, delay: 24_000 })
  assert.deepEqual(retryDecision(rateLimited(2, { delay: 2_000 }), 30, forbidden), { retry: true, delay: 30_000 })
  // Retry 5: OpenCode's nominal gap is capped at 10 000 ms. A delay of 11 000 ms is factor 1.1 on the 30 s cap.
  assert.deepEqual(retryDecision(rateLimited(6, { delay: 11_000 }), 15, forbidden), { retry: true, delay: 33_000 })
})

test("the derived factor is accepted at the tolerance edge", () => {
  // A ratio of 0.799 is inside the 0.001 tolerance, so the derived factor is used: 30 s x 0.799 = 23 970 ms.
  assert.deepEqual(retryDecision(rateLimited(2, { delay: 1_598 }), 30, forbidden), { retry: true, delay: 23_970 })
})

test("the fallback draw is used when OpenCode's delay is out of range", () => {
  // Ratio 0.79 is below 0.8 minus the tolerance; ratio 1.3 is above 1.2 plus it.
  assert.deepEqual(retryDecision(rateLimited(2, { delay: 1_580 }), 30, () => 0), { retry: true, delay: 24_000 })
  assert.deepEqual(retryDecision(rateLimited(2, { delay: 1_580 }), 30, () => 1), { retry: true, delay: 36_000 })
  assert.deepEqual(retryDecision(rateLimited(2, { delay: 2_600 }), 30, () => 1), { retry: true, delay: 36_000 })
})

test("the fallback draw is used when OpenCode's delay is missing or unusable", () => {
  for (const delay of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(retryDecision(rateLimited(2, { delay }), 30, () => 1), { retry: true, delay: 36_000 }, String(delay))
  }
  assert.deepEqual(retryDecision(rateLimited(2), 30, () => 1), { retry: true, delay: 36_000 })
})

test("the fallback draw is used when the error carries a Retry-After", () => {
  // Retry-After 10 ms is shorter than the wait, so the wait applies. The delay 2 000 ms would have been in range,
  // but it is not used because Retry-After is present: the factor is drawn (0.5 gives factor 1).
  assert.deepEqual(retryDecision(rateLimited(2, { retryAfterMs: 10, delay: 2_000 }), 30, sequence(0.5, 0)), {
    retry: true,
    delay: 30_000,
  })
})

// ---- Retry-After --------------------------------------------------------------------------------------------

test("a Retry-After longer than the wait is used in full, uncapped, with up-only jitter", () => {
  // The first draw is the factor (0.5 gives 1), the second is the Retry-After jitter.
  assert.equal(delayOf(retryDecision(rateLimited(2, { retryAfterMs: 3_600_000 }), 15, sequence(0.5, 0))), 3_600_000)
  assert.equal(delayOf(retryDecision(rateLimited(2, { retryAfterMs: 3_600_000 }), 15, sequence(0.5, 1))), 4_320_000)
})

test("a Retry-After longer than the wait is jitter-grown by up to 20%", () => {
  assert.equal(delayOf(retryDecision(rateLimited(2, { retryAfterMs: 40_000 }), 30, sequence(0.5, 0))), 40_000)
  assert.equal(delayOf(retryDecision(rateLimited(2, { retryAfterMs: 40_000 }), 30, sequence(0.5, 1))), 48_000)
})

test("a shorter Retry-After is ignored and the wait applies", () => {
  // Base 15 at retry 10 waits 30 s x factor: 24 000 ms at 0.8, which is longer than the 20 000 ms Retry-After.
  assert.equal(delayOf(retryDecision(rateLimited(11, { retryAfterMs: 20_000 }), 15, () => 0)), 24_000)
  assert.equal(delayOf(retryDecision(rateLimited(11, { retryAfterMs: 20_000 }), 15, () => 1)), 36_000)
})

test("a negative Retry-After is ignored", () => {
  assert.deepEqual(retryDecision(rateLimited(2, { retryAfterMs: -1 }), 30, () => 0.5), { retry: true, delay: 30_000 })
})

// ---- decisions OpenCode made ----------------------------------------------------------------------------------

test("a decision of retry false is left alone", () => {
  assert.equal(retryDecision(rateLimited(2, { retry: false }), 3, () => 0.5), undefined)
  assert.equal(retryDecision(rateLimited(2, { retry: false, retryAfterMs: 5_000 }), 3, () => 0.5), undefined)
})

test("a decision that is missing or not an object is left alone", () => {
  assert.equal(loose({ error: { type: "rate_limit", status: 429 }, attempt: 2 }), undefined)
  assert.equal(loose({ error: { type: "rate_limit", status: 429 }, attempt: 2, decision: null }), undefined)
  assert.equal(loose({ error: { type: "rate_limit", status: 429 }, attempt: 2, decision: "retry" }), undefined)
})

test("quota errors are never retried by the plugin", () => {
  assert.equal(retryDecision({ error: { type: "quota_exceeded" }, attempt: 2, decision: { retry: true, delay: 2_000 } }, 3), undefined)
  // A quota-style 429 is classed as quota, not rate-limit, so it is left to OpenCode.
  assert.equal(retryDecision({ error: { type: "provider.quota", status: 429 }, attempt: 2, decision: { retry: true, delay: 2_000 } }, 3), undefined)
  assert.equal(retryDecision({ error: { type: "provider.go-limit", status: 429, retryAfterMs: 120_000 }, attempt: 2, decision: { retry: true } }, 3), undefined)
})

test("timeouts and unreachable network errors are left to OpenCode", () => {
  assert.equal(retryDecision({ error: { type: "provider.timeout" }, attempt: 2, decision: { retry: true, delay: 2_000 } }, 3), undefined)
  assert.equal(retryDecision({ error: { type: "provider.transport" }, attempt: 2, decision: { retry: true, delay: 2_000 } }, 3), undefined)
  assert.equal(retryDecision({ error: { type: "unreachable" }, attempt: 2, decision: { retry: true, delay: 2_000 } }, 3), undefined)
})

test("non-rate-limit errors yield undefined", () => {
  const decision = { retry: true as const, delay: 2_000 }
  assert.equal(retryDecision({ error: { type: "unknown", status: 500 }, attempt: 2, decision }, 3), undefined)
  assert.equal(retryDecision({ error: { type: "mystery" }, attempt: 2, decision }, 3), undefined)
  assert.equal(retryDecision({ error: { type: "interrupted" }, attempt: 2, decision }, 3), undefined)
})

test("attempt below 2 yields no decision", () => {
  assert.equal(retryDecision(rateLimited(1), 3), undefined)
  assert.equal(retryDecision(rateLimited(0), 3), undefined)
  assert.equal(retryDecision(rateLimited(-5), 3), undefined)
})

// ---- never throws -------------------------------------------------------------------------------------------

test("garbage input never throws and yields undefined", () => {
  const garbage: unknown[] = [
    undefined,
    null,
    {},
    { attempt: 2 },
    { error: null, attempt: 2 },
    { error: {}, attempt: 2 },
    { error: { type: 42 }, attempt: 2 },
    { error: { type: "rate_limit", status: 429 }, attempt: Number.NaN, decision: { retry: true } },
    { error: { type: "rate_limit", status: 429 }, attempt: Number.POSITIVE_INFINITY, decision: { retry: true } },
    { error: { type: "rate_limit", status: 429 }, attempt: "2", decision: { retry: true } },
    { error: { type: "rate_limit", status: 429 }, attempt: 2.5, decision: { retry: true } },
  ]
  for (const input of garbage) assert.equal(loose(input), undefined)
})

test("garbage level or random source never throws", () => {
  assert.equal(loose(rateLimited(2), "medium"), undefined)
  assert.equal(loose(rateLimited(2), 0), undefined)
  assert.equal(loose(rateLimited(2), 1.5), undefined)
  assert.deepEqual(loose(rateLimited(2), 3, () => Number.NaN), { retry: true, delay: 3_000 })
  assert.equal(loose(rateLimited(2), 3, () => { throw new Error("boom") }), undefined)
})

// ---- capacity waits (ADR 0019) ------------------------------------------------------------------------------

test("CAPACITY_RETRIES is 10", () => {
  assert.equal(CAPACITY_RETRIES, 10)
})

test("a configured level waits base x 2^(retry-1) s, capped at 30 s", () => {
  const half = () => 0.5 // factor 1.0
  assert.equal(capacityWait(1, 3, half), 3_000)
  assert.equal(capacityWait(2, 3, half), 6_000)
  assert.equal(capacityWait(3, 3, half), 12_000)
  assert.equal(capacityWait(5, 3, half), 30_000)
  assert.equal(capacityWait(10, 3, half), 30_000)
})

test("with no level, the wait follows OpenCode's schedule, capped at 10 s", () => {
  const half = () => 0.5 // factor 1.0
  assert.equal(capacityWait(1, undefined, half), 2_000)
  assert.equal(capacityWait(2, undefined, half), 4_000)
  assert.equal(capacityWait(3, undefined, half), 8_000)
  assert.equal(capacityWait(4, undefined, half), 10_000)
  assert.equal(capacityWait(10, undefined, half), 10_000)
})

test("the capacity jitter spans [0.8, 1.2] of the nominal wait, rounded", () => {
  assert.equal(capacityWait(1, 3, () => 0), Math.round(3_000 * 0.8))
  assert.equal(capacityWait(1, 3, () => 1), Math.round(3_000 * 1.2))
  assert.equal(capacityWait(1, 3, () => 0.5), 3_000)
  assert.equal(capacityWait(3, undefined, () => 0), Math.round(8_000 * 0.8))
  assert.equal(capacityWait(3, undefined, () => 1), Math.round(8_000 * 1.2))
  assert.equal(capacityWait(3, undefined, () => 0.5), 8_000)
})

test("a retry below 1 or a non-integer retry is read as floor(retry), at least the first wait", () => {
  const half = () => 0.5
  assert.equal(capacityWait(0, 3, half), 3_000)
  assert.equal(capacityWait(-4, undefined, half), 2_000)
  assert.equal(capacityWait(Number.NaN, 3, half), 3_000)
  assert.equal(capacityWait(2.7, 3, half), 6_000)
})

test("an invalid level is treated as no level", () => {
  const half = () => 0.5
  for (const level of [0, 1.5, -2, "medium", null]) {
    assert.equal(capacityWait(1, level as BackoffLevel, half), 2_000, String(level))
    assert.equal(capacityWait(4, level as BackoffLevel, half), 10_000, String(level))
  }
})

