import { test } from "node:test"
import assert from "node:assert/strict"
import { BACKOFF_LEVELS, isBackoffLevel, retryDecision } from "../../src/backoff.ts"
import type { BackoffLevel, RetryInput } from "../../src/backoff.ts"

const WAITS: Record<BackoffLevel, readonly number[]> = {
  short: [2_000, 5_000, 10_000],
  standard: [5_000, 30_000, 60_000],
  long: [15_000, 45_000, 90_000, 180_000],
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
  test(`retryDecision uses the ${level} waits at random 0.5`, () => {
    WAITS[level].forEach((wait, index) => {
      const decision = retryDecision(rateLimited(index + 2), level, () => 0.5)
      assert.deepEqual(decision, { retry: true, delay: wait })
    })
  })
}

test("retryDecision maps attempt 2 to the level's first wait", () => {
  assert.deepEqual(retryDecision(rateLimited(2), "short", () => 0.5), { retry: true, delay: 2_000 })
  assert.deepEqual(retryDecision(rateLimited(2), "standard", () => 0.5), { retry: true, delay: 5_000 })
  assert.deepEqual(retryDecision(rateLimited(2), "long", () => 0.5), { retry: true, delay: 15_000 })
})

// ---- jitter -------------------------------------------------------------------------------------------------

test("random 0 gives the lower ±20% jitter bound", () => {
  assert.deepEqual(retryDecision(rateLimited(2), "short", () => 0), { retry: true, delay: 1_600 })
})

test("random just under 1 stays inside the upper ±20% jitter bound", () => {
  const decision = retryDecision(rateLimited(2), "short", () => 0.999)
  assert.deepEqual(decision, { retry: true, delay: 2_399 })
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
    const decision = retryDecision(rateLimited(lastValid), level, () => 0.5)
    assert.deepEqual(decision, { retry: true, delay: WAITS[level][WAITS[level].length - 1] })
    assert.deepEqual(retryDecision(rateLimited(lastValid + 1), level, () => 0.5), { retry: false })
  })
}

// ---- ask threshold ------------------------------------------------------------------------------------------

for (const level of BACKOFF_LEVELS) {
  test(`retryDecision respects the ${level} ask threshold`, () => {
    const threshold = WAITS[level][WAITS[level].length - 1]
    assert.deepEqual(retryDecision(rateLimited(2, threshold + 1), level, () => 0.5), { retry: false })
    assert.deepEqual(retryDecision(rateLimited(2, threshold), level, () => 0.5), { retry: true, delay: threshold })
  })
}

test("retryAfterMs larger than the wait but within the threshold becomes the delay", () => {
  assert.deepEqual(retryDecision(rateLimited(2, 7_000), "short", () => 0.5), { retry: true, delay: 7_000 })
})

test("a negative retryAfterMs is ignored", () => {
  assert.deepEqual(retryDecision(rateLimited(2, -1), "short", () => 0.5), { retry: true, delay: 2_000 })
})

// ---- only rate-limit and quota are ours ---------------------------------------------------------------------

test("quota errors are handled like rate-limit errors", () => {
  const quota: RetryInput = { error: { type: "quota_exceeded" }, attempt: 2 }
  assert.deepEqual(retryDecision(quota, "standard", () => 0.5), { retry: true, delay: 5_000 })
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
  assert.deepEqual(loose(rateLimited(2), "short", () => Number.NaN), { retry: true, delay: 2_000 })
  assert.equal(loose(rateLimited(2), "short", () => { throw new Error("boom") }), undefined)
})
