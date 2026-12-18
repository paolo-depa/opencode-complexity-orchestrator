import { test } from "node:test"
import assert from "node:assert/strict"
import type { BackoffLevel } from "../../src/backoff.ts"
import type { Config } from "../../src/config.ts"
import { AGENT_IDS } from "../../src/permissions.ts"
import { registerRetryHook, type RetryEvent, type RetryHookContext } from "../../src/retryHook.ts"
import type { RetryDecision } from "../../src/backoff.ts"

// ---- Fakes --------------------------------------------------------------------------------------------------

interface FakeRegistration {
  readonly name: string
  disposed: boolean
  dispose(): Promise<void>
}

/** A fake context that captures the retry callback and counts registrations. */
function makeCtx() {
  const registrations: FakeRegistration[] = []
  const callbacks: Array<(event: RetryEvent) => void> = []
  const ctx = {
    session: {
      async hook(name: "retry", callback: (event: RetryEvent) => void): Promise<FakeRegistration> {
        callbacks.push(callback)
        const registration: FakeRegistration = {
          name,
          disposed: false,
          async dispose() {
            registration.disposed = true
          },
        }
        registrations.push(registration)
        return registration
      },
    },
  }
  return { ctx, registrations, callbacks }
}

function configFor(backoff: Partial<Record<"low" | "medium" | "high", BackoffLevel | undefined>>): Config {
  return { backoff: { low: "standard", medium: "standard", high: "standard", ...backoff } } as unknown as Config
}

/** A retry event as OpenCode raises it: a 429 on the first retry, with OpenCode's own 2 s gap (factor 1). */
function retryEvent(overrides: Partial<RetryEvent> = {}): RetryEvent {
  return {
    sessionID: "ses_test",
    agent: AGENT_IDS.low,
    model: { providerID: "acme", id: "small" },
    error: { type: "api_error", message: "boom", status: 429 },
    attempt: 2,
    decision: { retry: true, delay: 2_000 },
    ...overrides,
  }
}

function decisionOf(event: RetryEvent): RetryDecision {
  return event.decision
}

// ---- Tier mapping -------------------------------------------------------------------------------------------

test("each worker agent maps to its tier and sets a retry decision for a rate-limit error", async () => {
  for (const agent of [AGENT_IDS.low, AGENT_IDS.medium, AGENT_IDS.high]) {
    const { ctx, callbacks } = makeCtx()
    const registration = await registerRetryHook(ctx, configFor({}))
    assert.ok(registration !== undefined)

    const event = retryEvent({ agent })
    callbacks[0](event)

    // The standard base is 5 s; OpenCode's own delay (2 s) gives factor 1.
    assert.deepEqual(decisionOf(event), { retry: true, delay: 5_000 }, `a rate-limit error retries for ${agent}`)
  }
})

test("the orchestrator and unrelated agents are ignored", async () => {
  for (const agent of [AGENT_IDS.orchestrator, "some-other-agent", ""]) {
    const { ctx, callbacks } = makeCtx()
    await registerRetryHook(ctx, configFor({}))

    const sentinel: RetryDecision = { retry: true, delay: 123 }
    const event = retryEvent({ agent, decision: sentinel })
    callbacks[0](event)

    assert.strictEqual(event.decision, sentinel, `${agent || "<empty>"} leaves the decision untouched`)
  }
})

// ---- Decisions ----------------------------------------------------------------------------------------------

test("a tier with an unset backoff leaves the decision to OpenCode", async () => {
  for (const agent of [AGENT_IDS.low, AGENT_IDS.medium, AGENT_IDS.high]) {
    const { ctx, callbacks } = makeCtx()
    await registerRetryHook(ctx, configFor({ low: undefined, medium: undefined, high: undefined }))

    const sentinel: RetryDecision = { retry: true, delay: 2_000 }
    const event = retryEvent({ agent, decision: sentinel })
    callbacks[0](event)

    assert.strictEqual(event.decision, sentinel, `${agent} keeps OpenCode's decision`)
  }
})

test("only the unset tier is left alone; a set tier still gets a decision", async () => {
  const { ctx, callbacks } = makeCtx()
  await registerRetryHook(ctx, configFor({ low: undefined, high: 3 }))

  const unset = retryEvent({ agent: AGENT_IDS.low, decision: { retry: true, delay: 2_000 } })
  callbacks[0](unset)
  assert.deepEqual(unset.decision, { retry: true, delay: 2_000 })

  const set = retryEvent({ agent: AGENT_IDS.high, decision: { retry: true, delay: 2_000 } })
  callbacks[0](set)
  assert.equal(set.decision.retry, true)
  if (set.decision.retry) assert.ok(set.decision.delay >= 3_000 * 0.8 && set.decision.delay <= 3_000 * 1.2, `got ${set.decision.delay}`)
})

test("a non-rate-limit error leaves the decision untouched", async () => {
  const { ctx, callbacks } = makeCtx()
  await registerRetryHook(ctx, configFor({}))

  const sentinel: RetryDecision = { retry: true, delay: 42 }
  const event = retryEvent({ decision: sentinel, error: { type: "validation", message: "bad input", status: 400 } })
  callbacks[0](event)

  assert.strictEqual(event.decision, sentinel)
})

test("a decision of retry false is left as OpenCode decided", async () => {
  const { ctx, callbacks } = makeCtx()
  await registerRetryHook(ctx, configFor({}))

  const sentinel: RetryDecision = { retry: false }
  const event = retryEvent({ decision: sentinel })
  callbacks[0](event)

  assert.strictEqual(event.decision, sentinel)
})

test("a quota error is never retried by the plugin", async () => {
  const { ctx, callbacks } = makeCtx()
  await registerRetryHook(ctx, configFor({ low: 3 }))

  const sentinel: RetryDecision = { retry: false }
  const event = retryEvent({
    agent: AGENT_IDS.low,
    error: { type: "quota_exceeded", message: "quota", retryAfterMs: 50_000 },
    decision: sentinel,
  })
  callbacks[0](event)

  assert.strictEqual(event.decision, sentinel)
})

test("the plugin does not limit the retry count: attempt 11 is still re-paced", async () => {
  const { ctx, callbacks } = makeCtx()
  // Base 3 at retry 10 is min(3 x 512, 30 s) = 30 s; OpenCode's delay of 10 s gives factor 1.
  await registerRetryHook(ctx, configFor({ low: 3 }))

  const event = retryEvent({ agent: AGENT_IDS.low, attempt: 11, decision: { retry: true, delay: 10_000 } })
  callbacks[0](event)

  assert.deepEqual(event.decision, { retry: true, delay: 30_000 })
})

test("an hour-long Retry-After is used in full, up-only jittered, by the hook", async () => {
  const { ctx, callbacks } = makeCtx()
  await registerRetryHook(ctx, configFor({ low: 3 }))

  const event = retryEvent({
    agent: AGENT_IDS.low,
    error: { type: "rate_limit", status: 429, retryAfterMs: 3_600_000 },
    decision: { retry: true, delay: 3_600_000 },
  })
  callbacks[0](event)

  const decision = decisionOf(event)
  assert.equal(decision.retry, true)
  if (decision.retry) assert.ok(decision.delay >= 3_600_000 && decision.delay <= 4_320_000, `got ${decision.delay}`)
})

test("levels differ per tier: a low short level retries sooner than a high long level", async () => {
  const low = makeCtx()
  await registerRetryHook(low.ctx, configFor({ low: "short" }))
  const lowEvent = retryEvent({ agent: AGENT_IDS.low })
  low.callbacks[0](lowEvent)

  const high = makeCtx()
  await registerRetryHook(high.ctx, configFor({ high: "long" }))
  const highEvent = retryEvent({ agent: AGENT_IDS.high })
  high.callbacks[0](highEvent)

  assert.deepEqual(decisionOf(lowEvent), { retry: true, delay: 3_000 })
  assert.deepEqual(decisionOf(highEvent), { retry: true, delay: 15_000 })
})

// ---- Robustness ---------------------------------------------------------------------------------------------

test("a garbage or throwing event never throws", async () => {
  const { ctx, callbacks } = makeCtx()
  await registerRetryHook(ctx, configFor({}))

  const garbage: unknown[] = [
    null,
    undefined,
    {},
    { agent: null },
    { agent: AGENT_IDS.low },
    { agent: AGENT_IDS.low, error: null },
    { agent: AGENT_IDS.low, error: { type: 42 }, attempt: "two" },
    { agent: AGENT_IDS.low, error: { type: "api_error", status: 429 }, attempt: 2, decision: null },
  ]
  for (const value of garbage) {
    assert.doesNotThrow(() => callbacks[0](value as RetryEvent), `event ${JSON.stringify(value)} must not throw`)
  }
})

test("a missing session hook returns undefined", async () => {
  assert.equal(await registerRetryHook({}, configFor({})), undefined)
  assert.equal(await registerRetryHook({ session: {} }, configFor({})), undefined)
  const nonFunctionHook = { session: { hook: 42 } } as unknown as RetryHookContext
  assert.equal(await registerRetryHook(nonFunctionHook, configFor({})), undefined)
})
