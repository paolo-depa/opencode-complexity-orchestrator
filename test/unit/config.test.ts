import { test } from "node:test"
import assert from "node:assert/strict"
import { formatModel, parallelCaps, parseModel, parseOptions, type Config } from "../../src/config.ts"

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
  assert.deepEqual(result.config.overrides, {})
})

test("orchestratorModel is rejected as an unknown option", () => {
  const result = parseOptions({ ...good, orchestratorModel: "acme/orch" })
  assert.ok(!result.ok)
  if (result.ok) return
  assert.ok(result.errors.some((error) => error.includes("orchestratorModel")))
})

test("overrides are honoured", () => {
  const result = parseOptions({ ...good, overrides: { low: "  be terse  ", medium: "  " } })
  assert.ok(result.ok)
  if (!result.ok) return
  assert.deepEqual(result.config.overrides, { low: "be terse" })
})

test("overrides rejects a non-string value for a tier", () => {
  const result = parseOptions({ ...good, overrides: { low: 3 } })
  assert.ok(!result.ok)
  if (!result.ok) assert.deepEqual(result.errors, ["overrides.low must be a string"])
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

test("unknown keys are reported (typos must not pass silently)", () => {
  const result = parseOptions({ ...good, model: "x", models: { ...good.models, huge: "acme/x" } })
  assert.ok(!result.ok)
  if (result.ok) return
  assert.equal(result.errors.length, 2)
  assert.ok(result.errors.some((error) => error.includes('unknown option "model"')))
})

test("orchestratorRemote is rejected as an unknown option", () => {
  const result = parseOptions({ ...good, orchestratorRemote: true })
  assert.ok(!result.ok)
  if (!result.ok) assert.match(result.errors[0], /unknown option "orchestratorRemote"/)
})

test("non-object options are rejected", () => {
  assert.ok(!parseOptions("text").ok)
  assert.ok(!parseOptions([]).ok)
})

test("telemetry is off by default", () => {
  for (const options of [good, { ...good, telemetry: undefined }, { ...good, telemetry: false }]) {
    const result = parseOptions(options)
    assert.ok(result.ok)
    if (result.ok) assert.equal(result.config.telemetry, false)
  }
})

test("telemetry true turns it on", () => {
  const result = parseOptions({ ...good, telemetry: true })
  assert.ok(result.ok)
  if (result.ok) assert.equal(result.config.telemetry, true)
})

test("the legacy telemetry object still turns it on, exactly like true", () => {
  for (const telemetry of [{}, { replies: true }, { replies: false }]) {
    const result = parseOptions({ ...good, telemetry })
    assert.ok(result.ok, `expected ${JSON.stringify(telemetry)} to be accepted`)
    if (result.ok) assert.equal(result.config.telemetry, true)
  }
})

test("telemetry rejects a non-boolean replies", () => {
  for (const replies of ["yes", 1, null]) {
    const result = parseOptions({ ...good, telemetry: { replies } })
    assert.ok(!result.ok, `expected failure for replies ${JSON.stringify(replies)}`)
    if (!result.ok) assert.deepEqual(result.errors, ["telemetry.replies must be true or false"])
  }
})

test("telemetry rejects unknown keys", () => {
  const result = parseOptions({ ...good, telemetry: { verbose: true } })
  assert.ok(!result.ok)
  if (!result.ok) {
    assert.deepEqual(result.errors, [
      'telemetry.verbose is not a valid option (valid: replies, which has no effect; use "telemetry": true)',
    ])
  }
})

test("telemetry rejects string, number, array and null values", () => {
  for (const value of ["yes", 3, [], null]) {
    const result = parseOptions({ ...good, telemetry: value })
    assert.ok(!result.ok, `expected failure for ${String(value)}`)
    if (!result.ok) assert.deepEqual(result.errors, ["telemetry must be true or false"])
  }
})

test("telemetry errors aggregate with errors from other options", () => {
  const result = parseOptions({ ...good, bogus: true, telemetry: { replies: "yes" } })
  assert.ok(!result.ok)
  if (result.ok) return
  assert.equal(result.errors.length, 2)
  assert.ok(result.errors.some((error) => error.includes("telemetry.replies")))
  assert.ok(result.errors.some((error) => error.includes('unknown option "bogus"')))
})

test("telemetry is listed among the valid options", () => {
  const result = parseOptions({ ...good, bogus: true })
  assert.ok(!result.ok)
  if (!result.ok) assert.match(result.errors[0], /valid options: .*\btelemetry\b/)
})

// ---- Model specs and overrides ---------------------------------------------------------------------------

test("ordinary model specs, including a variant, still parse", () => {
  assert.deepEqual(parseModel("acme/small"), { providerID: "acme", id: "small" })
  assert.deepEqual(parseModel("acme/strong#max"), { providerID: "acme", id: "strong", variant: "max" })
})

test("overrides may contain ordinary newlines and tabs", () => {
  const result = parseOptions({ ...good, overrides: { low: "one\ntwo\tthree" } })
  assert.ok(result.ok)
  if (result.ok) assert.equal(result.config.overrides.low, "one\ntwo\tthree")
})

test("each tier map rejects an unknown key with the same not-a-complexity message", () => {
  const cases = [
    ["overrides", { huge: "text" }],
    ["backoff", { huge: "short" }],
    ["onBackoffExpire", { huge: "loop" }],
  ] as const
  for (const [option, value] of cases) {
    const result = parseOptions({ ...good, [option]: value })
    assert.ok(!result.ok, `expected failure for ${option}`)
    if (!result.ok) assert.deepEqual(result.errors, [`${option}.huge is not a complexity (use low, medium, high)`])
  }
})

// ---- backoff levels --------------------------------------------------------------------------------------

test("backoff is undefined for every tier when absent (OpenCode's default applies)", () => {
  const result = parseOptions(good)
  assert.ok(result.ok)
  if (result.ok) assert.deepEqual(result.config.backoff, { low: undefined, medium: undefined, high: undefined })
})

test("backoff partial map leaves the other tiers undefined", () => {
  const result = parseOptions({ ...good, backoff: { low: 1, high: 3 } })
  assert.ok(result.ok)
  if (result.ok) assert.deepEqual(result.config.backoff, { low: 1, medium: undefined, high: 3 })
})

test("backoff accepts positive integers in seconds", () => {
  const result = parseOptions({ ...good, backoff: { low: 1, medium: 30, high: 7 } })
  assert.ok(result.ok)
  if (result.ok) assert.deepEqual(result.config.backoff, { low: 1, medium: 30, high: 7 })
})

test("backoff accepts the named levels as strings", () => {
  const result = parseOptions({ ...good, backoff: { low: "short", medium: "standard", high: "long" } })
  assert.ok(result.ok)
  if (result.ok) assert.deepEqual(result.config.backoff, { low: "short", medium: "standard", high: "long" })
})

test("backoff rejects a non-object", () => {
  for (const value of ["short", [], 3, true]) {
    const result = parseOptions({ ...good, backoff: value })
    assert.ok(!result.ok, `expected failure for ${JSON.stringify(value)}`)
    if (!result.ok) assert.deepEqual(result.errors, ["backoff must be an object like { low: 1, high: 3 }"])
  }
})

test("backoff rejects a key that is not a complexity", () => {
  const result = parseOptions({ ...good, backoff: { huge: "short" } })
  assert.ok(!result.ok)
  if (!result.ok) assert.deepEqual(result.errors, ["backoff.huge is not a complexity (use low, medium, high)"])
})

test("backoff rejects a value that is not a positive integer or a named level", () => {
  for (const value of [0, -1, 2.5, "medium", "forever", true, null, "3", []]) {
    const result = parseOptions({ ...good, backoff: { low: value } })
    assert.ok(!result.ok, `expected failure for ${JSON.stringify(value)}`)
    if (!result.ok)
      assert.deepEqual(result.errors, ['backoff.low must be a positive integer (seconds) or "short", "standard" or "long"'])
  }
})

test("backoff is listed among the valid options", () => {
  const result = parseOptions({ ...good, bogus: true })
  assert.ok(!result.ok)
  if (!result.ok) assert.match(result.errors[0], /valid options: .*\bbackoff\b/)
})

test("an existing options object without backoff still parses (backward compatible)", () => {
  const result = parseOptions({ ...good, telemetry: true })
  assert.ok(result.ok)
  if (result.ok) assert.deepEqual(result.config.backoff, { low: undefined, medium: undefined, high: undefined })
})

// ---- onBackoffExpire --------------------------------------------------------------------------------------

const askEverywhere = { low: "ask", medium: "ask", high: "ask" }

test("onBackoffExpire defaults to ask for every tier when absent", () => {
  const result = parseOptions(good)
  assert.ok(result.ok)
  if (result.ok) assert.deepEqual(result.config.onBackoffExpire, askEverywhere)
})

test("onBackoffExpire partial map keeps ask for the other tiers", () => {
  const result = parseOptions({ ...good, onBackoffExpire: { low: "loop", high: "ask" } })
  assert.ok(result.ok)
  if (result.ok) assert.deepEqual(result.config.onBackoffExpire, { low: "loop", medium: "ask", high: "ask" })
})

test("onBackoffExpire accepts both actions for every tier", () => {
  const result = parseOptions({ ...good, onBackoffExpire: { low: "loop", medium: "ask", high: "loop" } })
  assert.ok(result.ok)
  if (result.ok) assert.deepEqual(result.config.onBackoffExpire, { low: "loop", medium: "ask", high: "loop" })
})

test("onBackoffExpire rejects a non-object", () => {
  for (const value of ["ask", [], 3, true]) {
    const result = parseOptions({ ...good, onBackoffExpire: value })
    assert.ok(!result.ok, `expected failure for ${JSON.stringify(value)}`)
    if (!result.ok) assert.deepEqual(result.errors, ['onBackoffExpire must be an object like { low: "loop", high: "ask" }'])
  }
})

test("onBackoffExpire rejects a key that is not a complexity", () => {
  const result = parseOptions({ ...good, onBackoffExpire: { huge: "loop" } })
  assert.ok(!result.ok)
  if (!result.ok) assert.deepEqual(result.errors, ["onBackoffExpire.huge is not a complexity (use low, medium, high)"])
})

test("onBackoffExpire rejects a value that is not an action", () => {
  const result = parseOptions({ ...good, onBackoffExpire: { low: "forever" } })
  assert.ok(!result.ok)
  if (!result.ok) assert.deepEqual(result.errors, ['onBackoffExpire.low must be "ask" or "loop"'])
})

test("onBackoffExpire is listed among the valid options", () => {
  const result = parseOptions({ ...good, bogus: true })
  assert.ok(!result.ok)
  if (!result.ok) assert.match(result.errors[0], /valid options: .*\bonBackoffExpire\b/)
})

test("an existing options object without onBackoffExpire still parses (backward compatible)", () => {
  const result = parseOptions({ ...good, telemetry: true })
  assert.ok(result.ok)
  if (result.ok) assert.deepEqual(result.config.onBackoffExpire, askEverywhere)
})

// ---- maxEscalations and maxParallel -----------------------------------------------------------------------

test("maxEscalations defaults to 2 and maxParallel defaults to undefined when absent", () => {
  const result = parseOptions(good)
  assert.ok(result.ok)
  if (result.ok) {
    assert.equal(result.config.maxEscalations, 2)
    assert.equal(result.config.maxParallel, undefined)
  }
})

test("maxEscalations and maxParallel honour valid positive integers", () => {
  const result = parseOptions({ ...good, maxEscalations: 5, maxParallel: 3 })
  assert.ok(result.ok)
  if (result.ok) {
    assert.equal(result.config.maxEscalations, 5)
    assert.equal(result.config.maxParallel, 3)
  }
})

test("maxEscalations rejects anything that is not a positive integer", () => {
  for (const value of [0, -1, 2.5, "3", true, null, []]) {
    const result = parseOptions({ ...good, maxEscalations: value })
    assert.ok(!result.ok, `expected failure for ${JSON.stringify(value)}`)
    if (!result.ok) assert.deepEqual(result.errors, ["maxEscalations must be a positive integer (>= 1)"])
  }
})

const MAX_PARALLEL_SCALAR_ERROR = "maxParallel must be a positive integer (>= 1) or an object like { global: 4, high: 1 }"

function parsedConfig(options: unknown): Config {
  const result = parseOptions(options)
  assert.ok(result.ok, `expected ${JSON.stringify(options)} to parse: ${result.ok ? "" : result.errors.join("; ")}`)
  return (result as { ok: true; config: Config }).config
}

test("maxParallel rejects anything that is not a positive integer or an object", () => {
  for (const value of [0, -1, 2.5, "3", true, null, []]) {
    const result = parseOptions({ ...good, maxParallel: value })
    assert.ok(!result.ok, `expected failure for ${JSON.stringify(value)}`)
    if (!result.ok) assert.deepEqual(result.errors, [MAX_PARALLEL_SCALAR_ERROR])
  }
})

test("maxParallel as a number is stored and read as a global cap", () => {
  const config = parsedConfig({ ...good, maxParallel: 3 })
  assert.equal(config.maxParallel, 3)
  assert.deepEqual(parallelCaps(config), { global: 3, tiers: {} })
})

test("maxParallel as a full object stores all four values and reads them as caps", () => {
  const config = parsedConfig({ ...good, maxParallel: { global: 4, low: 2, medium: 2, high: 1 } })
  assert.deepEqual(config.maxParallel, { global: 4, low: 2, medium: 2, high: 1 })
  assert.deepEqual(parallelCaps(config), { global: 4, tiers: { low: 2, medium: 2, high: 1 } })
})

test("maxParallel partial objects store only the given keys and omit absent caps", () => {
  const low = parsedConfig({ ...good, maxParallel: { low: 2 } })
  assert.deepEqual(low.maxParallel, { low: 2 })
  assert.deepEqual(parallelCaps(low), { tiers: { low: 2 } })

  const global = parsedConfig({ ...good, maxParallel: { global: 2 } })
  assert.deepEqual(global.maxParallel, { global: 2 })
  assert.deepEqual(parallelCaps(global), { global: 2, tiers: {} })
})

test("maxParallel empty object means no caps", () => {
  const config = parsedConfig({ ...good, maxParallel: {} })
  assert.deepEqual(config.maxParallel, {})
  assert.deepEqual(parallelCaps(config), { tiers: {} })
})

test("maxParallel keys set to undefined are absent, not stored", () => {
  const config = parsedConfig({ ...good, maxParallel: { low: undefined } })
  assert.deepEqual(config.maxParallel, {})
  assert.equal("low" in (config.maxParallel as object), false)
})

test("maxParallel absent reads as no caps", () => {
  assert.deepEqual(parallelCaps(parsedConfig(good)), { tiers: {} })
})

test("parallelCaps does not mutate the config", () => {
  const config = parsedConfig({ ...good, maxParallel: { global: 4, high: 1 } })
  const before = structuredClone(config)
  parallelCaps(config)
  assert.deepEqual(config, before)
})

test("maxParallel object rejects an unknown key", () => {
  const result = parseOptions({ ...good, maxParallel: { huge: 1 } })
  assert.ok(!result.ok)
  if (!result.ok) assert.deepEqual(result.errors, ["maxParallel.huge is not a cap (use global, low, medium, high)"])
})

test("maxParallel object rejects bad values for each key", () => {
  const cases = [
    ["global", 0],
    ["low", -1],
    ["medium", 2.5],
    ["high", "3"],
    ["low", true],
    ["low", null],
    ["low", []],
  ] as const
  for (const [key, value] of cases) {
    const result = parseOptions({ ...good, maxParallel: { [key]: value } })
    assert.ok(!result.ok, `expected failure for ${key} ${JSON.stringify(value)}`)
    if (!result.ok) assert.deepEqual(result.errors, [`maxParallel.${key} must be a positive integer (>= 1)`])
  }
})

test("an existing options object without maxParallel still parses as no caps (backward compatible)", () => {
  const config = parsedConfig({ ...good, telemetry: true })
  assert.deepEqual(parallelCaps(config), { tiers: {} })
})

test("maxEscalations is listed among the valid options", () => {
  const result = parseOptions({ ...good, bogus: true })
  assert.ok(!result.ok)
  if (!result.ok) assert.match(result.errors[0], /valid options: .*\bmaxEscalations\b/)
})

test("maxParallel is listed among the valid options", () => {
  const result = parseOptions({ ...good, bogus: true })
  assert.ok(!result.ok)
  if (!result.ok) assert.match(result.errors[0], /valid options: .*\bmaxParallel\b/)
})

test("an existing options object without maxEscalations or maxParallel still parses (backward compatible)", () => {
  const result = parseOptions({ ...good, telemetry: true })
  assert.ok(result.ok)
  if (result.ok) {
    assert.equal(result.config.maxEscalations, 2)
    assert.equal(result.config.maxParallel, undefined)
  }
})

