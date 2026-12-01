// Pure price classification. OpenCode's model catalog gives each model a list of USD-per-million-token price
// tiers. An empty list means the price is unknown; a list of all-zero tiers means the model is explicitly free.
// No runtime imports, no side effects.

import type { Price } from "./types.ts"

/** One catalog price tier. `tier` narrows by context size; the numbers are USD per million tokens. */
export interface ModelPriceTier {
  readonly tier?: { readonly type: string; readonly size: number }
  readonly input: number
  readonly output: number
  readonly cache: { readonly read: number; readonly write: number }
}

// A tier is "priced" when it has at least one finite positive number; "free" when all four fields are exactly 0;
// "unknown" when it has a non-finite (NaN, Infinity) or negative field and no finite positive one. We trust a
// price only when a finite positive number is present, so a NaN tier with nothing positive counts as unknown.
function tierState(tier: ModelPriceTier): Price {
  const values = [tier.input, tier.output, tier.cache.read, tier.cache.write]
  let suspicious = false
  for (const value of values) {
    if (Number.isFinite(value) && value > 0) return "priced"
    if (!Number.isFinite(value) || value < 0) suspicious = true
  }
  return suspicious ? "unknown" : "free"
}

/**
 * Classify a model's catalog price list. Undefined, null or an empty list -> "unknown" (OpenCode then records
 * cost 0 on messages, indistinguishable from free). Every tier all-zero -> "free". Any priced tier -> "priced".
 * A list with no priced tier but some tier whose numbers cannot be trusted -> "unknown".
 */
export function priceState(cost: readonly ModelPriceTier[] | undefined | null): Price {
  if (cost === undefined || cost === null || cost.length === 0) return "unknown"
  let sawUnknown = false
  for (const tier of cost) {
    const state = tierState(tier)
    if (state === "priced") return "priced"
    if (state === "unknown") sawUnknown = true
  }
  return sawUnknown ? "unknown" : "free"
}

/**
 * Combine the price states of several dispatches/steps that are summed. This only says whether EVERYTHING is
 * priceable: any "unknown" input makes the total "unknown" (the caller renders that total as partial, and a total
 * of only-unknown rows as "n/a"); otherwise any "priced" input makes it "priced"; else all are "free".
 * Callers that need partial detail count the individual states themselves.
 */
export function combinePrice(a: Price, b: Price): Price {
  if (a === "unknown" || b === "unknown") return "unknown"
  if (a === "priced" || b === "priced") return "priced"
  return "free"
}
