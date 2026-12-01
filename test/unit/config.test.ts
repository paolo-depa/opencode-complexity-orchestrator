import { test } from "node:test"
import assert from "node:assert/strict"
import { findUnavailable, formatModel, parseModel, parseOptions } from "../../src/config.ts"

const good = { models: { low: "acme/small", medium: "acme/mid", high: "acme/strong#max" } }

test("parseModel splits provider, model and variant", () => {
  assert.deepEqual(parseModel("acme/small"), { providerID: "acme", id: "small" })
  assert.deepEqual(parseModel("acme/strong#max"), { providerID: "acme", id: "strong", variant: "max" })
  assert.deepEqual(parseModel("router/vendor/model@v1"), { providerID: "router", id: "vendor/model@v1" })
})

test("parseModel rejects malformed specs", () => {
  for (const bad of ["", "   ", "nomodel", "/model", "provider/", "a/b#", "a/b#c#d", 3, undefined, null])
    assert.equal(typeof parseModel(bad), "string", `expected an error for ${String(bad)}`)
})

test("formatModel round-trips", () => {
  for (const spec of ["acme/small", "acme/strong#max", "router/vendor/model@v1"])
    assert.equal(formatModel(parseModel(spec) as any), spec)
})

test("valid options apply defaults", () => {
  const result = parseOptions(good)
  assert.ok(result.ok)
  if (!result.ok) return
  assert.equal(formatModel(result.config.orchestratorModel), "acme/strong#max")
  assert.deepEqual(result.config.remote, { low: "deny", medium: "deny", high: "ask" })
  assert.deepEqual(result.config.overrides, {})
})

test("explicit orchestratorModel, remote and overrides are honoured", () => {
  const result = parseOptions({ ...good, orchestratorModel: "acme/orch", remote: { high: "deny" }, overrides: { low: "  be terse  ", medium: "  " } })
  assert.ok(result.ok)
  if (!result.ok) return
  assert.equal(formatModel(result.config.orchestratorModel), "acme/orch")
  assert.equal(result.config.remote.high, "deny")
  assert.equal(result.config.remote.low, "deny")
  assert.deepEqual(result.config.overrides, { low: "be terse" })
})

test("missing options fail closed with every problem listed", () => {
  for (const options of [undefined, null, {}]) {
    const result = parseOptions(options)
    assert.ok(!result.ok)
  }
  const result = parseOptions({ models: { low: "acme/small" } })
  assert.ok(!result.ok)
  if (result.ok) return
  assert.deepEqual(result.errors, ["missing models.medium", "missing models.high"])
})

test("remote can never be allow", () => {
  const result = parseOptions({ ...good, remote: { low: "allow" } })
  assert.ok(!result.ok)
  if (!result.ok) assert.match(result.errors[0], /never "allow"/)
})

test("unknown keys are reported (typos must not pass silently)", () => {
  const result = parseOptions({ ...good, model: "x", models: { ...good.models, huge: "acme/x" }, remote: { tiny: "deny" } })
  assert.ok(!result.ok)
  if (result.ok) return
  assert.equal(result.errors.length, 3)
  assert.ok(result.errors.some((error) => error.includes('unknown option "model"')))
})

test("non-object options are rejected", () => {
  assert.ok(!parseOptions("text").ok)
  assert.ok(!parseOptions([]).ok)
})

test("findUnavailable names each unknown model", () => {
  const result = parseOptions(good)
  assert.ok(result.ok)
  if (!result.ok) return
  const available = [{ providerID: "acme", id: "small" }, { providerID: "acme", id: "mid" }]
  const problems = findUnavailable(result.config, available)
  assert.equal(problems.length, 2)
  assert.ok(problems[0].startsWith("models.high: acme/strong"))
  assert.ok(problems[1].startsWith("orchestratorModel: acme/strong"))
  assert.deepEqual(findUnavailable(result.config, [...available, { providerID: "acme", id: "strong" }]), [])
})

test("findUnavailable checks the variant against what the model offers", () => {
  const result = parseOptions(good)
  assert.ok(result.ok)
  if (!result.ok) return
  const models = [
    { providerID: "acme", id: "small" },
    { providerID: "acme", id: "mid" },
    { providerID: "acme", id: "strong", variants: ["low", "high"] },
  ]
  const problems = findUnavailable(result.config, models)
  assert.equal(problems.length, 2)
  assert.match(problems[0], /models\.high: acme\/strong has no variant "max" \(it offers: low, high\)/)
  const fine = parseOptions({ models: { ...good.models, high: "acme/strong#high" } })
  assert.ok(fine.ok)
  if (fine.ok) assert.deepEqual(findUnavailable(fine.config, models), [])
})

test("variants are not checked when the catalog does not list any for the model", () => {
  const result = parseOptions(good)
  assert.ok(result.ok)
  if (!result.ok) return
  const models = ["small", "mid", "strong"].map((id) => ({ providerID: "acme", id }))
  assert.deepEqual(findUnavailable(result.config, models), [])
})
