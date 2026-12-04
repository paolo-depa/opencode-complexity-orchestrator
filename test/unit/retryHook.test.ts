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

function configFor(backoff: Partial<Record<"low" | "medium" | "high", BackoffLevel>>): Config {
  return { backoff: { low: "standard", medium: "standard", high: "standard", ...backoff } } as unknown as Config
}

function retryEvent(overrides: Partial<RetryEvent> = {}): RetryEvent {
  return {
    sessionID: "ses_test",
    agent: AGENT_IDS.low,
    model: { providerID: "acme", id: "small" },
    error: { type: "api_error", message: "boom", status: 429 },
    attempt: 2,
    decision: { retry: false },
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

    const decision = decisionOf(event)
    assert.equal(decision.retry, true, `a rate-limit error retries for ${agent}`)
    if (decision.retry) assert.ok(decision.delay >= 4000 && decision.delay <= 6000, `standard wait, got ${decision.delay}`)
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

test("a non-rate-limit error leaves the decision untouched", async () => {
  const { ctx, callbacks } = makeCtx()
  await registerRetryHook(ctx, configFor({}))

  const sentinel: RetryDecision = { retry: true, delay: 42 }
  const event = retryEvent({ decision: sentinel, error: { type: "validation", message: "bad input", status: 400 } })
  callbacks[0](event)

  assert.strictEqual(event.decision, sentinel)
})

test("a quota error asking for more than the level threshold forces { retry: false }", async () => {
  const { ctx, callbacks } = makeCtx()
  await registerRetryHook(ctx, configFor({ low: "short" }))

  // The short level's ask threshold is its last wait: 10_000ms.
  const event = retryEvent({
    agent: AGENT_IDS.low,
    error: { type: "quota_exceeded", message: "quota", retryAfterMs: 20_000 },
  })
  callbacks[0](event)

  assert.deepEqual(event.decision, { retry: false })
})

test("an attempt beyond the ladder forces { retry: false }", async () => {
  const { ctx, callbacks } = makeCtx()
  // The short level offers three waits, covering attempts 2, 3 and 4.
  await registerRetryHook(ctx, configFor({ low: "short" }))

  const event = retryEvent({ agent: AGENT_IDS.low, attempt: 5 })
  callbacks[0](event)

  assert.deepEqual(event.decision, { retry: false })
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

  const lowDecision = decisionOf(lowEvent)
  const highDecision = decisionOf(highEvent)
  assert.equal(lowDecision.retry, true)
  assert.equal(highDecision.retry, true)
  if (lowDecision.retry && highDecision.retry) {
    assert.ok(lowDecision.delay >= 1600 && lowDecision.delay <= 2400, `short wait, got ${lowDecision.delay}`)
    assert.ok(highDecision.delay >= 12_000 && highDecision.delay <= 18_000, `long wait, got ${highDecision.delay}`)
    assert.ok(highDecision.delay > lowDecision.delay)
  }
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
