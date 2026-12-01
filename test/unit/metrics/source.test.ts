import { test } from "node:test"
import assert from "node:assert/strict"
import type { Plugin } from "@opencode/plugin"
import { createSource } from "../../../src/metrics/source.ts"
import type { SessionSource } from "../../../src/metrics/types.ts"

// Type-level check: createSource must be assignable to the adapter shape the rest of the code expects.
const _check: (ctx: Pick<Plugin.Context, "session" | "model">) => SessionSource = createSource
void _check

type Ctx = Pick<Plugin.Context, "session" | "model">

// Fake context built by hand. Everything is cast through `unknown` because the real domains carry many
// members we do not exercise here.
function makeCtx(
  session: {
    list?: (input: any) => Promise<any>
    get?: (input: any) => Promise<any>
    context?: (input: any) => Promise<any>
  } = {},
  model: { list?: () => Promise<any> } = {},
): Ctx {
  return {
    session: {
      list: session.list ?? (async () => ({ data: [], cursor: {} })),
      get:
        session.get ??
        (async () => {
          throw new Error("unexpected session.get")
        }),
      context: session.context ?? (async () => []),
    },
    model: {
      list: model.list ?? (async () => ({ location: {}, data: [] })),
    },
  } as unknown as Ctx
}

function tokens(parts: { input?: number; output?: number; reasoning?: number; cacheRead?: number; cacheWrite?: number } = {}) {
  return {
    input: parts.input ?? 0,
    output: parts.output ?? 0,
    reasoning: parts.reasoning ?? 0,
    cache: { read: parts.cacheRead ?? 0, write: parts.cacheWrite ?? 0 },
  }
}

function sessionInfo(overrides: any = {}) {
  return {
    id: "child-1",
    parentID: "parent-1",
    agent: "medium",
    model: { providerID: "acme", id: "mid" },
    cost: 0,
    tokens: tokens(),
    time: { created: 100, updated: 200 },
    ...overrides,
  }
}

function assistant(overrides: any = {}) {
  return {
    id: "a-1",
    type: "assistant",
    agent: "orchestrator",
    model: { providerID: "acme", id: "mid" },
    time: { created: 100, completed: 150 },
    content: [{ type: "text", text: "hello" }],
    ...overrides,
  }
}

function idle(overrides: any = {}) {
  return {
    id: "i-1",
    type: "idle",
    time: { created: 200 },
    outcome: "failed",
    ...overrides,
  }
}

const textPart = (text: string) => ({ type: "text", text })
const reasoningPart = (text: string) => ({ type: "reasoning", text })
const toolPart = () => ({ type: "tool", name: "read" })

// ---- children ---------------------------------------------------------------------------------------------

test("children pages through every page in order", async () => {
  const pages = [
    { data: [sessionInfo({ id: "a", time: { created: 1, updated: 1 } })], cursor: { next: "p1" } },
    { data: [sessionInfo({ id: "b", time: { created: 2, updated: 2 } })], cursor: { next: "p2" } },
    { data: [sessionInfo({ id: "c", time: { created: 3, updated: 3 } })], cursor: {} },
  ]
  const calls: any[] = []
  const ctx = makeCtx({
    list: async (input) => {
      calls.push(input)
      const index = input.cursor === undefined ? 0 : Number(String(input.cursor).slice(1))
      return pages[index]
    },
  })

  const refs = await createSource(ctx).children("parent-x")

  assert.deepEqual(
    refs.map((ref) => ref.id),
    ["a", "b", "c"],
  )
  assert.deepEqual(
    refs.map((ref) => ref.created),
    [1, 2, 3],
  )
  assert.equal(refs[0].agent, "medium")
  assert.equal(calls.length, 3)
  for (const call of calls) {
    assert.equal(call.limit, 200)
    assert.equal(call.order, "asc")
    assert.equal(call.parentID, "parent-x")
  }
})

test("children stops after the 50-page cap", async () => {
  let calls = 0
  const ctx = makeCtx({
    list: async () => {
      calls += 1
      return { data: [sessionInfo({ id: `s${calls}` })], cursor: { next: `p${calls}` } }
    },
  })

  const refs = await createSource(ctx).children("p")

  assert.equal(calls, 50)
  assert.equal(refs.length, 50)
})

// ---- child ------------------------------------------------------------------------------------------------

test("child maps session info, tokens, cost and price", async () => {
  const info = sessionInfo({
    id: "c1",
    parentID: "p1",
    agent: "high",
    model: { providerID: "acme", id: "big" },
    cost: 1.5,
    tokens: tokens({ input: 10, output: 20, reasoning: 5, cacheRead: 3, cacheWrite: 4 }),
    outcome: "succeeded",
    time: { created: 100, updated: 200, busy: 110, idle: 190 },
  })
  const ctx = makeCtx(
    { get: async () => info },
    { list: async () => ({ data: [{ providerID: "acme", id: "big", cost: [{ input: 1, output: 2, cache: { read: 0, write: 0 } }] }] }) },
  )

  const child = await createSource(ctx).child("c1")

  assert.ok(child)
  assert.equal(child.id, "c1")
  assert.equal(child.parentID, "p1")
  assert.equal(child.agent, "high")
  assert.deepEqual(child.model, { providerID: "acme", id: "big" })
  assert.equal(child.created, 100)
  assert.equal(child.busy, 110)
  assert.equal(child.idle, 190)
  assert.equal(child.outcome, "succeeded")
  assert.deepEqual(child.tokens, { input: 10, cacheRead: 3, cacheWrite: 4, output: 20, reasoning: 5 })
  assert.equal(child.cost, 1.5)
  assert.equal(child.price, "priced")
  assert.equal(child.error, undefined)
})

test("child without a model has unknown price and no model", async () => {
  const ctx = makeCtx({ get: async () => sessionInfo({ model: undefined }) })

  const child = await createSource(ctx).child("c")

  assert.ok(child)
  assert.equal(child.model, undefined)
  assert.equal(child.price, "unknown")
})

test("failed child reads its error from the last assistant message", async () => {
  const messages = [
    assistant({ id: "a1", time: { created: 10, completed: 20 }, content: [textPart("ok")] }),
    assistant({ id: "a2", time: { created: 30, completed: 40 }, content: [], error: { type: "provider", message: "boom", status: 500 } }),
  ]
  const ctx = makeCtx({ get: async () => sessionInfo({ outcome: "failed" }), context: async () => messages })

  const child = await createSource(ctx).child("c")

  assert.deepEqual(child?.error, { type: "provider", status: 500 })
})

test("failed child reads the last message with an error (idle wins)", async () => {
  const messages = [
    assistant({ id: "a1", time: { created: 10, completed: 20 }, error: { type: "assistant_error", message: "earlier", status: 400 } }),
    idle({ time: { created: 50 }, outcome: "interrupted", error: { type: "interrupted", message: "stopped", status: 499 } }),
  ]
  const ctx = makeCtx({ get: async () => sessionInfo({ outcome: "interrupted" }), context: async () => messages })

  const child = await createSource(ctx).child("c")

  assert.deepEqual(child?.error, { type: "interrupted", status: 499 })
})

test("a succeeded child never reads its context for an error", async () => {
  let contextCalls = 0
  const ctx = makeCtx({
    get: async () => sessionInfo({ outcome: "succeeded" }),
    context: async () => {
      contextCalls += 1
      return []
    },
  })

  const child = await createSource(ctx).child("c")

  assert.equal(child?.error, undefined)
  assert.equal(contextCalls, 0)
})

test("child defaults missing tokens to zero", async () => {
  const ctx = makeCtx({ get: async () => sessionInfo({ tokens: undefined }) })

  const child = await createSource(ctx).child("c")

  assert.deepEqual(child?.tokens, { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0 })
})

// ---- not-found handling -----------------------------------------------------------------------------------

test("child returns undefined for every not-found shape", async () => {
  const errors = [
    Object.assign(new Error("nope"), { name: "NotFoundError" }),
    Object.assign(new Error("nope"), { _tag: "not_found" }),
    Object.assign(new Error("nope"), { type: "not-found" }),
    Object.assign(new Error("nope"), { code: "NOTFOUND" }),
    new Error("session not found"),
  ]
  for (const error of errors) {
    const ctx = makeCtx({
      get: async () => {
        throw error
      },
    })
    assert.equal(await createSource(ctx).child("c"), undefined)
  }
})

test("child rethrows a non-not-found error", async () => {
  const boom = new Error("boom")
  const ctx = makeCtx({
    get: async () => {
      throw boom
    },
  })

  await assert.rejects(
    () => createSource(ctx).child("c"),
    (error) => error === boom,
  )
})

test("exists reports presence, absence and survives a transient error", async () => {
  const present = await createSource(makeCtx({ get: async () => sessionInfo() })).exists("s")
  assert.equal(present, true)

  const gone = await createSource(
    makeCtx({
      get: async () => {
        throw Object.assign(new Error("x"), { code: "not_found" })
      },
    }),
  ).exists("s")
  assert.equal(gone, false)

  const transient = await createSource(
    makeCtx({
      get: async () => {
        throw new Error("boom")
      },
    }),
  ).exists("s")
  assert.equal(transient, true)
})

// ---- finalText --------------------------------------------------------------------------------------------

test("finalText returns the last assistant message with text", async () => {
  const messages = [assistant({ id: "a1", content: [textPart("first")] }), assistant({ id: "a2", content: [textPart("second")] })]
  const ctx = makeCtx({ context: async () => messages })

  assert.equal(await createSource(ctx).finalText("c"), "second")
})

test("finalText skips assistants without non-blank text", async () => {
  const messages = [
    assistant({ id: "a1", content: [textPart("real answer")] }),
    assistant({ id: "a2", content: [reasoningPart("thinking")] }),
    assistant({ id: "a3", content: [textPart("   ")] }),
    assistant({ id: "a4", content: [toolPart()] }),
  ]
  const ctx = makeCtx({ context: async () => messages })

  assert.equal(await createSource(ctx).finalText("c"), "real answer")
})

test("finalText returns undefined when no assistant text exists", async () => {
  const ctx = makeCtx({ context: async () => [assistant({ content: [reasoningPart("hmm")] })] })

  assert.equal(await createSource(ctx).finalText("c"), undefined)
})

test("finalText joins several text parts and trims", async () => {
  const messages = [assistant({ content: [textPart("  hello"), textPart("world  "), reasoningPart("skip")] })]
  const ctx = makeCtx({ context: async () => messages })

  assert.equal(await createSource(ctx).finalText("c"), "hello\nworld")
})

// ---- steps ------------------------------------------------------------------------------------------------

test("steps keeps only assistant messages inside the window", async () => {
  const messages = [
    assistant({ id: "before", time: { created: 5, completed: 6 } }),
    assistant({ id: "in", time: { created: 20, completed: 30 } }),
    assistant({ id: "after", time: { created: 90, completed: 95 } }),
    idle({ time: { created: 40 } }),
  ]
  const ctx = makeCtx({ context: async () => messages })

  const read = await createSource(ctx).steps("s", 10, 50)

  assert.equal(read.steps.length, 1)
  assert.equal(read.steps[0].created, 20)
  assert.equal(read.steps[0].completed, 30)
  assert.deepEqual(read.steps[0].model, { providerID: "acme", id: "mid" })
  // The "before" message was created at 5 <= from, so nothing older was hidden by a compaction.
  assert.equal(read.complete, true)
})

test("steps.complete is false when only newer messages are visible", async () => {
  const messages = [assistant({ time: { created: 100, completed: 110 } })]
  const ctx = makeCtx({ context: async () => messages })

  const read = await createSource(ctx).steps("s", 10, 200)

  assert.equal(read.complete, false)
})

test("steps.complete is true for an empty context", async () => {
  const ctx = makeCtx({ context: async () => [] })

  const read = await createSource(ctx).steps("s", 10, 20)

  assert.deepEqual(read.steps, [])
  assert.equal(read.complete, true)
})

test("steps maps cost, tokens and price, defaulting missing tokens to zero", async () => {
  const messages = [
    assistant({
      time: { created: 20, completed: 30 },
      cost: 0.5,
      tokens: tokens({ input: 7, output: 8 }),
      model: { providerID: "acme", id: "big" },
    }),
    assistant({ time: { created: 40, completed: 50 }, model: { providerID: "acme", id: "big" } }),
  ]
  const ctx = makeCtx(
    { context: async () => messages },
    { list: async () => ({ data: [{ providerID: "acme", id: "big", cost: [{ input: 1, output: 1, cache: { read: 0, write: 0 } }] }] }) },
  )

  const read = await createSource(ctx).steps("s", 0, 100)

  assert.equal(read.steps.length, 2)
  assert.equal(read.steps[0].cost, 0.5)
  assert.deepEqual(read.steps[0].tokens, { input: 7, cacheRead: 0, cacheWrite: 0, output: 8, reasoning: 0 })
  assert.equal(read.steps[0].price, "priced")
  assert.equal(read.steps[1].cost, undefined)
  assert.deepEqual(read.steps[1].tokens, { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0 })
})

// ---- priceOf ----------------------------------------------------------------------------------------------

test("priceOf returns unknown for a model missing from the catalog", async () => {
  const ctx = makeCtx({}, { list: async () => ({ data: [] }) })

  assert.equal(await createSource(ctx).priceOf({ providerID: "acme", id: "nope" }), "unknown")
})

test("priceOf classifies an empty cost list as unknown", async () => {
  const ctx = makeCtx({}, { list: async () => ({ data: [{ providerID: "acme", id: "m", cost: [] }] }) })

  assert.equal(await createSource(ctx).priceOf({ providerID: "acme", id: "m" }), "unknown")
})

test("priceOf classifies an all-zero cost list as free", async () => {
  const ctx = makeCtx({}, { list: async () => ({ data: [{ providerID: "acme", id: "m", cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }] }] }) })

  assert.equal(await createSource(ctx).priceOf({ providerID: "acme", id: "m" }), "free")
})

test("priceOf classifies a priced model", async () => {
  const ctx = makeCtx({}, { list: async () => ({ data: [{ providerID: "acme", id: "m", cost: [{ input: 3, output: 15, cache: { read: 1, write: 2 } }] }] }) })

  assert.equal(await createSource(ctx).priceOf({ providerID: "acme", id: "m" }), "priced")
})

test("priceOf reads the catalog once per source", async () => {
  let calls = 0
  const ctx = makeCtx(
    {},
    {
      list: async () => {
        calls += 1
        return { data: [{ providerID: "acme", id: "m", cost: [{ input: 1, output: 1, cache: { read: 0, write: 0 } }] }] }
      },
    },
  )
  const source = createSource(ctx)

  assert.equal(await source.priceOf({ providerID: "acme", id: "m" }), "priced")
  assert.equal(await source.priceOf({ providerID: "acme", id: "m" }), "priced")
  assert.equal(await source.priceOf({ providerID: "acme", id: "other" }), "unknown")
  assert.equal(calls, 1)
})
