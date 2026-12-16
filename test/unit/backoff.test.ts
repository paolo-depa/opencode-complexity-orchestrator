import { test } from "node:test"
import assert from "node:assert/strict"
import { BACKOFF_LEVELS, isBackoffLevel, retryDecision } from "../../src/backoff.ts"
import type { BackoffLevel, RetryDecision, RetryInput } from "../../src/backoff.ts"

const WAITS: Record<BackoffLevel, readonly number[]> = {
  short: [3_000, 6_000, 12_000, 24_000, 48_000],
  standard: [5_000, 10_000, 20_000, 40_000, 80_000],
  long: [15_000, 30_000, 60_000, 120_000, 240_000],
}

function rateLimited(attempt: number, retryAfterMs?: number): RetryInput {
  return {
    error: {
      type: "rate_limit",
      status: 429,
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    },
    attempt,
  }
}

/** Calls retryDecision with runtime garbage the type system would normally reject. */
function loose(input: unknown, level: unknown = "short", random: unknown = () => 0.5): unknown {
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

// ---- isBackoffLevel -----------------------------------------------------------------------------------------

test("isBackoffLevel accepts each level and rejects everything else", () => {
  for (const level of BACKOFF_LEVELS) assert.equal(isBackoffLevel(level), true)
  assert.equal(isBackoffLevel("medium"), false)
  assert.equal(isBackoffLevel(""), false)
  assert.equal(isBackoffLevel(undefined), false)
  assert.equal(isBackoffLevel(null), false)
  assert.equal(isBackoffLevel(1), false)
  assert.equal(isBackoffLevel({ level: "short" }), false)
})

// ---- waits per level ----------------------------------------------------------------------------------------

for (const level of BACKOFF_LEVELS) {
  test(`retryDecision uses the ${level} waits at full jitter`, () => {
    WAITS[level].forEach((wait, index) => {
      const decision = retryDecision(rateLimited(index + 2), level, () => 1)
      assert.deepEqual(decision, { retry: true, delay: wait })
    })
  })
}

test("retryDecision maps attempt 2 to the level's first wait", () => {
  assert.deepEqual(retryDecision(rateLimited(2), "short", () => 1), { retry: true, delay: 3_000 })
  assert.deepEqual(retryDecision(rateLimited(2), "standard", () => 1), { retry: true, delay: 5_000 })
  assert.deepEqual(retryDecision(rateLimited(2), "long", () => 1), { retry: true, delay: 15_000 })
})

// ---- jitter -------------------------------------------------------------------------------------------------

test("the first wait never drops below the 3 s floor", () => {
  for (const level of BACKOFF_LEVELS) {
    for (const r of [0, 0.5, 0.999]) {
      const delay = delayOf(retryDecision(rateLimited(2), level, () => r))
      assert.ok(delay >= 3_000, `${level} at random ${r} produced ${delay}`)
      if (level === "short") assert.equal(delay, 3_000)
    }
  }
})

test("equal jitter spans half the step up to just under the full step", () => {
  // short step 3 is 12_000: high enough that the 3 s floor does not bite.
  assert.equal(delayOf(retryDecision(rateLimited(4), "short", () => 0)), 6_000)
  assert.equal(delayOf(retryDecision(rateLimited(4), "short", () => 0.999)), 11_994)
})

// ---- attempt index and exhaustion ---------------------------------------------------------------------------

test("attempt below 2 yields no decision", () => {
  assert.equal(retryDecision(rateLimited(1), "short"), undefined)
  assert.equal(retryDecision(rateLimited(0), "short"), undefined)
  assert.equal(retryDecision(rateLimited(-5), "short"), undefined)
})

for (const level of BACKOFF_LEVELS) {
  test(`retryDecision exhausts the ${level} waits`, () => {
    const lastValid = WAITS[level].length + 1
    const decision = retryDecision(rateLimited(lastValid), level, () => 1)
    assert.deepEqual(decision, { retry: true, delay: WAITS[level][WAITS[level].length - 1] })
    assert.deepEqual(retryDecision(rateLimited(lastValid + 1), level, () => 1), { retry: false })
  })
}

// ---- ask threshold ------------------------------------------------------------------------------------------

for (const level of BACKOFF_LEVELS) {
  test(`retryDecision respects the ${level} ask threshold`, () => {
    const threshold = WAITS[level][WAITS[level].length - 1]
    assert.deepEqual(retryDecision(rateLimited(2, threshold + 1), level, () => 0), { retry: false })
    assert.deepEqual(retryDecision(rateLimited(2, threshold), level, () => 0), { retry: true, delay: threshold })
  })
}

test("retryAfterMs larger than the wait but within the threshold becomes the delay", () => {
  assert.deepEqual(retryDecision(rateLimited(2, 7_000), "short", () => 0), { retry: true, delay: 7_000 })
})

test("a retry-after within the threshold is always honored", () => {
  const lower = delayOf(retryDecision(rateLimited(2, 7_000), "short", sequence(0, 0)))
  assert.ok(lower >= 7_000)
  const upper = delayOf(retryDecision(rateLimited(2, 7_000), "short", sequence(0, 0.999)))
  assert.ok(upper >= 7_000)
})

test("retry-after gets up-only jitter and dominates when larger than the step", () => {
  assert.equal(delayOf(retryDecision(rateLimited(2, 30_000), "short", sequence(0, 0))), 30_000)
  assert.equal(delayOf(retryDecision(rateLimited(2, 30_000), "short", sequence(1, 1))), 36_000)
})

test("a negative retryAfterMs is ignored", () => {
  assert.deepEqual(retryDecision(rateLimited(2, -1), "short", () => 0.5), { retry: true, delay: 3_000 })
})

test("the default random source keeps every level within its bounds", () => {
  const shortDelay = delayOf(retryDecision(rateLimited(2), "short"))
  assert.ok(shortDelay >= 3_000 && shortDelay <= 12_000, `short produced ${shortDelay}`)
  const standardDelay = delayOf(retryDecision(rateLimited(2), "standard"))
  assert.ok(standardDelay >= 3_000 && standardDelay <= 10_000, `standard produced ${standardDelay}`)
  const longDelay = delayOf(retryDecision(rateLimited(2), "long"))
  assert.ok(longDelay >= 3_000 && longDelay <= 30_000, `long produced ${longDelay}`)
})

test("the short ask threshold matches its last wait", () => {
  assert.deepEqual(retryDecision(rateLimited(2, 48_001), "short", () => 0), { retry: false })
  assert.deepEqual(retryDecision(rateLimited(2, 48_000), "short", () => 0), { retry: true, delay: 48_000 })
})

// ---- only rate-limit and quota are ours ---------------------------------------------------------------------

test("quota errors are handled like rate-limit errors", () => {
  const quota: RetryInput = { error: { type: "quota_exceeded" }, attempt: 2 }
  assert.deepEqual(retryDecision(quota, "standard", () => 1), { retry: true, delay: 5_000 })
})

test("non-rate-limit errors yield undefined", () => {
  assert.equal(retryDecision({ error: { type: "unknown", status: 500 }, attempt: 2 }, "short"), undefined)
  assert.equal(retryDecision({ error: { type: "mystery" }, attempt: 2 }, "short"), undefined)
  assert.equal(retryDecision({ error: { type: "interrupted" }, attempt: 2 }, "short"), undefined)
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
    { error: { type: "rate_limit", status: 429 }, attempt: Number.NaN },
    { error: { type: "rate_limit", status: 429 }, attempt: Number.POSITIVE_INFINITY },
    { error: { type: "rate_limit", status: 429 }, attempt: "2" },
    { error: { type: "rate_limit", status: 429 }, attempt: 2.5 },
  ]
  for (const input of garbage) assert.equal(loose(input), undefined)
})

test("garbage level or random source never throws", () => {
  assert.equal(loose(rateLimited(2), "medium"), undefined)
  assert.deepEqual(loose(rateLimited(2), "short", () => Number.NaN), { retry: true, delay: 3_000 })
  assert.equal(loose(rateLimited(2), "short", () => { throw new Error("boom") }), undefined)
})
