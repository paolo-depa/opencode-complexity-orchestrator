import { test } from "node:test"
import assert from "node:assert/strict"
import { combinePrice, priceState } from "../../../src/metrics/price.ts"
import type { ModelPriceTier } from "../../../src/metrics/price.ts"

function tier(input: number, output: number, read = 0, write = 0, contextSize?: number): ModelPriceTier {
  const base = { input, output, cache: { read, write } }
  return contextSize === undefined ? base : { ...base, tier: { type: "context", size: contextSize } }
}

const free = tier(0, 0)
const priced = tier(3, 15, 0.3, 3.75)

test("an empty price list is unknown", () => {
  assert.equal(priceState([]), "unknown")
})

test("undefined is unknown", () => {
  assert.equal(priceState(undefined), "unknown")
})

test("null is unknown", () => {
  assert.equal(priceState(null), "unknown")
})

test("a single priced tier is priced", () => {
  assert.equal(priceState([priced]), "priced")
})

test("a single all-zero tier is free", () => {
  assert.equal(priceState([free]), "free")
})

test("several tiers with one non-zero tier is priced", () => {
  assert.equal(priceState([free, free, tier(0, 2)]), "priced")
})

test("context-sized tiers are priced from their numbers, not their sizes", () => {
  assert.equal(priceState([tier(0, 0, 0, 0, 200_000)]), "free")
  assert.equal(priceState([tier(1, 0, 0, 0, 200_000), tier(0, 0, 0, 0, 1_000_000)]), "priced")
})

test("a cache-only price is priced", () => {
  assert.equal(priceState([tier(0, 0, 0.5, 0)]), "priced")
})

test("a NaN tier with no positive number is unknown overall", () => {
  assert.equal(priceState([tier(Number.NaN, 0)]), "unknown")
})

test("a NaN tier beside a free tier is unknown overall", () => {
  assert.equal(priceState([free, tier(Number.NaN, 0)]), "unknown")
})

test("a NaN field is priced when another field is positive", () => {
  assert.equal(priceState([tier(Number.NaN, 5)]), "priced")
})

test("a negative field with no positive number is unknown", () => {
  assert.equal(priceState([tier(-1, 0)]), "unknown")
})

test("a negative field is priced when another field is positive", () => {
  assert.equal(priceState([tier(-1, 5)]), "priced")
})

test("a priced tier wins over an untrusted tier", () => {
  assert.equal(priceState([tier(Number.NaN, 0), priced]), "priced")
})

test("combinePrice: the full 3x3 table", () => {
  const cases: [Parameters<typeof combinePrice>[0], Parameters<typeof combinePrice>[1], ReturnType<typeof combinePrice>][] = [
    ["unknown", "unknown", "unknown"],
    ["unknown", "free", "unknown"],
    ["unknown", "priced", "unknown"],
    ["free", "unknown", "unknown"],
    ["free", "free", "free"],
    ["free", "priced", "priced"],
    ["priced", "unknown", "unknown"],
    ["priced", "free", "priced"],
    ["priced", "priced", "priced"],
  ]
  for (const [a, b, expected] of cases) assert.equal(combinePrice(a, b), expected, `${a} + ${b}`)
})
