// Adapter from the plugin context (ctx.session / ctx.model) to the pure SessionSource port.
//
// Create ONE source per report: it caches the model catalog (read lazily, once) and each model's price
// state for the lifetime of that report. Building a fresh source per report keeps the catalog reasonably
// fresh between reports without re-reading it for every child/step. Nothing here logs or throws for
// missing optional fields: every absent token count defaults to 0, and messages are never copied out
// (only an error's type and status are read).

import type { Plugin } from "@opencode/plugin"
import type { ChildError, ChildInfo, ChildRef, ModelKey, OrchestratorStep, Price, SessionSource, StepsRead, Tokens } from "./types.ts"
import { priceState } from "./price.ts"

/** At most 50 pages of 200 children = 10,000 direct children; a hard stop against a stuck cursor. */
const MAX_PAGES = 50
const PAGE_SIZE = 200

const NOT_FOUND = /not[\s_-]*found/i

/** A not-found error may surface as a thrown Error (name), an Effect tag, a type or a code, or via its message. */
function isNotFound(error: unknown): boolean {
  if (typeof error === "string") return NOT_FOUND.test(error)
  if (error === null || typeof error !== "object") return false
  const record = error as Record<string, unknown>
  for (const field of ["name", "_tag", "type", "code"] as const) {
    const value = record[field]
    if (typeof value === "string" && NOT_FOUND.test(value)) return true
  }
  const message = record["message"]
  return typeof message === "string" && NOT_FOUND.test(message)
}

/** The catalog cost list accepted by priceState; derived so this adapter need not restate the tier shape. */
type CostList = Parameters<typeof priceState>[0]

interface RawTokens {
  readonly input?: number
  readonly output?: number
  readonly reasoning?: number
  readonly cache?: { readonly read?: number; readonly write?: number }
}

function tokensOf(tokens: RawTokens | undefined): Tokens {
  return {
    input: tokens?.input ?? 0,
    cacheRead: tokens?.cache?.read ?? 0,
    cacheWrite: tokens?.cache?.write ?? 0,
    output: tokens?.output ?? 0,
    reasoning: tokens?.reasoning ?? 0,
  }
}

/**
 * Build a SessionSource over the plugin context. One source per report; the model catalog and the price
 * state of each model key are cached for the source's lifetime.
 */
export function createSource(ctx: Pick<Plugin.Context, "session" | "model">): SessionSource {
  let catalog: Promise<Map<string, CostList>> | undefined
  const prices = new Map<string, Price>()

  const loadCatalog = (): Promise<Map<string, CostList>> => {
    catalog ??= ctx.model.list().then(({ data }) => {
      const byKey = new Map<string, CostList>()
      for (const model of data) {
        byKey.set(`${String(model.providerID)}/${String(model.id)}`, model.cost)
      }
      return byKey
    })
    return catalog
  }

  const priceOf = async (model: ModelKey): Promise<Price> => {
    const key = `${model.providerID}/${model.id}`
    const cached = prices.get(key)
    if (cached !== undefined) return cached
    const byKey = await loadCatalog()
    const cost = byKey.get(key)
    const price = cost === undefined ? "unknown" : priceState(cost)
    prices.set(key, price)
    return price
  }

  const children = async (parentID: string): Promise<readonly ChildRef[]> => {
    const refs: ChildRef[] = []
    let cursor: string | undefined
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const response = await ctx.session.list({ parentID, limit: PAGE_SIZE, order: "asc", cursor })
      for (const info of response.data) {
        refs.push(
          info.agent !== undefined
            ? { id: String(info.id), created: info.time.created, agent: String(info.agent) }
            : { id: String(info.id), created: info.time.created },
        )
      }
      const next = response.cursor?.next ?? undefined
      if (next === undefined) break
      cursor = String(next)
    }
    return refs
  }

  /** Last message that carries an error: only its type and status are kept, never messages. */
  const readChildError = async (childID: string): Promise<ChildError | undefined> => {
    const messages = await ctx.session.context({ sessionID: childID })
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]
      if (message.type !== "assistant" && message.type !== "idle") continue
      const error = message.error
      if (error === undefined) continue
      return typeof error.status === "number" ? { type: String(error.type), status: error.status } : { type: String(error.type) }
    }
    return undefined
  }

  const child = async (childID: string): Promise<ChildInfo | undefined> => {
    let info
    try {
      info = await ctx.session.get({ sessionID: childID })
    } catch (error) {
      if (isNotFound(error)) return undefined
      throw error
    }

    const model: ModelKey | undefined = info.model ? { providerID: String(info.model.providerID), id: String(info.model.id) } : undefined
    const price = model === undefined ? "unknown" : await priceOf(model)
    const error = info.outcome === "failed" || info.outcome === "interrupted" ? await readChildError(childID) : undefined

    return {
      id: String(info.id),
      parentID: info.parentID !== undefined ? String(info.parentID) : "",
      ...(info.agent !== undefined ? { agent: String(info.agent) } : {}),
      ...(model !== undefined ? { model } : {}),
      created: info.time.created,
      ...(info.time.busy !== undefined ? { busy: info.time.busy } : {}),
      ...(info.time.idle !== undefined ? { idle: info.time.idle } : {}),
      ...(info.outcome !== undefined ? { outcome: info.outcome } : {}),
      tokens: tokensOf(info.tokens),
      cost: typeof info.cost === "number" ? info.cost : undefined,
      ...(error !== undefined ? { error } : {}),
      price,
    }
  }

  const finalText = async (childID: string): Promise<string | undefined> => {
    const messages = await ctx.session.context({ sessionID: childID })
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]
      if (message.type !== "assistant") continue
      const texts: string[] = []
      for (const part of message.content) {
        if (part.type === "text") texts.push(part.text)
      }
      const joined = texts.join("\n").trim()
      if (joined.length > 0) return joined
    }
    return undefined
  }

  const steps = async (sessionID: string, from: number, to: number): Promise<StepsRead> => {
    const messages = await ctx.session.context({ sessionID })
    // Nothing older than `from` was hidden by a compaction when the context is empty or still shows a
    // message created at or before the window start.
    const complete = messages.length === 0 || messages.some((message) => message.time.created <= from)
    const found: OrchestratorStep[] = []
    for (const message of messages) {
      if (message.type !== "assistant") continue
      const created = message.time.created
      if (created < from || created > to) continue
      const model: ModelKey = { providerID: String(message.model.providerID), id: String(message.model.id) }
      found.push({
        created,
        ...(message.time.completed !== undefined ? { completed: message.time.completed } : {}),
        model,
        tokens: tokensOf(message.tokens),
        cost: typeof message.cost === "number" ? message.cost : undefined,
        price: await priceOf(model),
      })
    }
    return { steps: found, complete }
  }

  const exists = async (sessionID: string): Promise<boolean> => {
    try {
      await ctx.session.get({ sessionID })
      return true
    } catch (error) {
      // A transient failure must never cause markers to be pruned: only a clear not-found means gone.
      return !isNotFound(error)
    }
  }

  return { children, child, finalText, steps, priceOf, exists }
}
