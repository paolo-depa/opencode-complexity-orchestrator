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

const remoteDefaults = { read: "allow", write: "ask", git: true, github: true, extraCommands: [] }

test("orchestratorRemote defaults when absent and when true", () => {
  for (const options of [good, { ...good, orchestratorRemote: true }]) {
    const result = parseOptions(options)
    assert.ok(result.ok)
    if (!result.ok) return
    assert.deepEqual(result.config.orchestratorRemote, remoteDefaults)
  }
})

test("orchestratorRemote false switches the feature off", () => {
  const result = parseOptions({ ...good, orchestratorRemote: false })
  assert.ok(result.ok)
  if (result.ok) assert.equal(result.config.orchestratorRemote, false)
})

test("orchestratorRemote partial object merges with the defaults", () => {
  const result = parseOptions({ ...good, orchestratorRemote: { read: "deny", git: false } })
  assert.ok(result.ok)
  if (!result.ok) return
  assert.deepEqual(result.config.orchestratorRemote, { read: "deny", write: "ask", git: false, github: true, extraCommands: [] })
})

test("orchestratorRemote.write never allows", () => {
  const result = parseOptions({ ...good, orchestratorRemote: { write: "allow" } })
  assert.ok(!result.ok)
  if (result.ok) return
  assert.deepEqual(result.errors, ['orchestratorRemote.write must be "ask" or "deny" (never "allow": remote writes always need the user\'s approval)'])
})

test("orchestratorRemote accepts ask and deny levels", () => {
  const result = parseOptions({ ...good, orchestratorRemote: { read: "ask", write: "deny" } })
  assert.ok(result.ok)
  if (!result.ok) return
  const remote = result.config.orchestratorRemote
  assert.ok(remote !== false)
  assert.equal(remote.read, "ask")
  assert.equal(remote.write, "deny")
  const denied = parseOptions({ ...good, orchestratorRemote: { read: "deny" } })
  assert.ok(denied.ok)
  if (denied.ok) {
    const remote2 = denied.config.orchestratorRemote
    assert.ok(remote2 !== false)
    assert.equal(remote2.read, "deny")
  }
})

test("orchestratorRemote rejects unknown keys", () => {
  const result = parseOptions({ ...good, orchestratorRemote: { sudo: true } })
  assert.ok(!result.ok)
  if (!result.ok) assert.match(result.errors[0], /orchestratorRemote\.sudo/)
})

test("orchestratorRemote rejects wrong types", () => {
  const cases: [unknown, RegExp][] = [
    [{ read: 3 }, /orchestratorRemote\.read/],
    [{ git: "yes" }, /orchestratorRemote\.git must be a boolean/],
    [{ extraCommands: "glab *" }, /orchestratorRemote\.extraCommands must be an array/],
    [{ extraCommands: [""] }, /orchestratorRemote\.extraCommands\[0\]/],
  ]
  for (const [orchestratorRemote, pattern] of cases) {
    const result = parseOptions({ ...good, orchestratorRemote })
    assert.ok(!result.ok, `expected failure for ${JSON.stringify(orchestratorRemote)}`)
    if (!result.ok) assert.match(result.errors[0], pattern)
  }
})

test("orchestratorRemote extraCommands must start with a program and stay on one line", () => {
  for (const entry of ["*", "? foo", "*foo"]) {
    const result = parseOptions({ ...good, orchestratorRemote: { extraCommands: [entry] } })
    assert.ok(!result.ok, `expected failure for ${entry}`)
    if (!result.ok) assert.match(result.errors[0], /orchestratorRemote\.extraCommands\[0\]/)
  }
  const newline = parseOptions({ ...good, orchestratorRemote: { extraCommands: ["glab api\nrm"] } })
  assert.ok(!newline.ok)
  if (!newline.ok) assert.match(newline.errors[0], /orchestratorRemote\.extraCommands\[0\]/)
})

test("orchestratorRemote extraCommands are trimmed and stored", () => {
  const result = parseOptions({ ...good, orchestratorRemote: { extraCommands: ["  glab api  ", "  tea issues  "] } })
  assert.ok(result.ok)
  if (!result.ok) return
  const remote = result.config.orchestratorRemote
  assert.ok(remote !== false)
  assert.deepEqual(remote.extraCommands, ["glab api", "tea issues"])
})

test("orchestratorRemote rejects string, array, number and null values", () => {
  for (const value of ["yes", [], 3, null]) {
    const result = parseOptions({ ...good, orchestratorRemote: value })
    assert.ok(!result.ok, `expected failure for ${String(value)}`)
    if (!result.ok) assert.match(result.errors[0], /orchestratorRemote/)
  }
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
  const result = parseOptions({ ...good, remote: { low: "allow" }, telemetry: { replies: "yes" } })
  assert.ok(!result.ok)
  if (result.ok) return
  assert.equal(result.errors.length, 2)
  assert.ok(result.errors.some((error) => error.includes("telemetry.replies")))
  assert.ok(result.errors.some((error) => error.includes("remote.low")))
})

test("telemetry is listed among the valid options", () => {
  const result = parseOptions({ ...good, bogus: true })
  assert.ok(!result.ok)
  if (!result.ok) assert.match(result.errors[0], /valid options: .*\btelemetry\b/)
})

test("orchestratorRemote errors aggregate with errors from other options", () => {
  const result = parseOptions({ ...good, remote: { low: "allow" }, orchestratorRemote: { write: "allow" } })
  assert.ok(!result.ok)
  if (result.ok) return
  assert.equal(result.errors.length, 2)
  assert.ok(result.errors.some((error) => error.includes("orchestratorRemote.write")))
  assert.ok(result.errors.some((error) => error.includes("remote.low")))
})

test("allowCommands defaults to an empty list", () => {
  const result = parseOptions(good)
  assert.ok(result.ok)
  if (result.ok) assert.deepEqual(result.config.allowCommands, [])
})

test("allowCommands entries are trimmed and stored", () => {
  const result = parseOptions({ ...good, allowCommands: ["  npm test  ", " npm run build "] })
  assert.ok(result.ok)
  if (result.ok) assert.deepEqual(result.config.allowCommands, ["npm test", "npm run build"])
})

test("allowCommands rejects a non-array", () => {
  for (const value of ["npm test", 3, null, {}, true]) {
    const result = parseOptions({ ...good, allowCommands: value })
    assert.ok(!result.ok, `expected failure for ${String(value)}`)
    if (!result.ok) assert.match(result.errors[0], /allowCommands must be an array/)
  }
})

test("allowCommands rejects non-string entries", () => {
  for (const entry of [3, null, {}, true, []]) {
    const result = parseOptions({ ...good, allowCommands: ["npm test", entry] })
    assert.ok(!result.ok, `expected failure for ${JSON.stringify(entry)}`)
    if (!result.ok) assert.match(result.errors[0], /allowCommands\[1\]/)
  }
})

test("allowCommands rejects empty entries", () => {
  for (const entry of ["", "   "]) {
    const result = parseOptions({ ...good, allowCommands: [entry] })
    assert.ok(!result.ok, `expected failure for "${entry}"`)
    if (!result.ok) assert.match(result.errors[0], /allowCommands\[0\]/)
  }
})

test("allowCommands rejects control characters", () => {
  for (const entry of ["npm\t test", "npm \u0001 test", "npm \u007f test", "\tnpm test"]) {
    const result = parseOptions({ ...good, allowCommands: [entry] })
    assert.ok(!result.ok, `expected failure for ${JSON.stringify(entry)}`)
    if (!result.ok) assert.match(result.errors[0], /allowCommands\[0\].*control/)
  }
})

test("allowCommands rejects newlines", () => {
  for (const entry of ["npm test\nrm -rf x", "npm test\rrm -rf x"]) {
    const result = parseOptions({ ...good, allowCommands: [entry] })
    assert.ok(!result.ok, `expected failure for ${JSON.stringify(entry)}`)
    if (!result.ok) assert.match(result.errors[0], /allowCommands\[0\]/)
  }
})

test("allowCommands rejects entries starting with a wildcard", () => {
  for (const entry of ["*", "? foo", "*foo"]) {
    const result = parseOptions({ ...good, allowCommands: [entry] })
    assert.ok(!result.ok, `expected failure for "${entry}"`)
    if (!result.ok) assert.match(result.errors[0], /allowCommands\[0\]/)
  }
})

test("allowCommands rejects a shell, interpreter or launcher as the first word", () => {
  const entries = [
    "bash -c x", "/bin/bash x", "sh -c x", "zsh -c x", "dash -c x", "fish -c x",
    "env X=1 foo", "/usr/bin/env X=1 foo", "xargs ls", "eval x", "exec x", "sudo x",
    "su user", "nohup x", "time x", "python x", "/usr/bin/python3 x", "node x",
    "deno x", "bun x", "perl x", "ruby x", "php x", "lua x",
  ]
  for (const entry of entries) {
    const result = parseOptions({ ...good, allowCommands: [entry] })
    assert.ok(!result.ok, `expected failure for "${entry}"`)
    if (!result.ok) assert.match(result.errors[0], /allowCommands\[0\]/)
  }
})

test("allowCommands rejects more than 50 entries", () => {
  const fifty = Array.from({ length: 50 }, (_, index) => `echo ${index}`)
  const ok = parseOptions({ ...good, allowCommands: fifty })
  assert.ok(ok.ok)

  const result = parseOptions({ ...good, allowCommands: [...fifty, "echo 50"] })
  assert.ok(!result.ok)
  if (!result.ok) assert.match(result.errors[0], /allowCommands must have at most 50 entries/)
})

test("allowCommands rejects entries longer than 200 characters", () => {
  const result = parseOptions({ ...good, allowCommands: ["npm " + "a".repeat(200)] })
  assert.ok(!result.ok)
  if (!result.ok) assert.match(result.errors[0], /allowCommands\[0\].*200/)
})

test("allowCommands errors aggregate with errors from other options", () => {
  const result = parseOptions({ ...good, remote: { low: "allow" }, allowCommands: ["bash -c x"] })
  assert.ok(!result.ok)
  if (result.ok) return
  assert.equal(result.errors.length, 2)
  assert.ok(result.errors.some((error) => error.includes("allowCommands[0]")))
  assert.ok(result.errors.some((error) => error.includes("remote.low")))
})

// ---- Control and formatting characters -------------------------------------------------------------------

test("parseModel rejects control and formatting characters without echoing them", () => {
  const bad = ["acme/sm\u001ball", "acme/str\u202eong", "ac\u0007me/small", "acme/\u200bmodel", "acme/mod\u0085el"]
  for (const spec of bad) {
    const result = parseModel(spec)
    assert.equal(typeof result, "string", `expected an error for ${JSON.stringify(spec)}`)
    assert.equal(result, "must not contain control or formatting characters")
  }
})

test("ordinary model specs, including a variant, still parse", () => {
  assert.deepEqual(parseModel("acme/small"), { providerID: "acme", id: "small" })
  assert.deepEqual(parseModel("acme/strong#max"), { providerID: "acme", id: "strong", variant: "max" })
})

test("a model id with a control character fails closed without echoing it", () => {
  const result = parseOptions({ ...good, models: { ...good.models, low: "acme/sm\u001ball" } })
  assert.ok(!result.ok)
  if (result.ok) return
  assert.deepEqual(result.errors, ["models.low: must not contain control or formatting characters"])
  assert.ok(!result.errors.some((error) => error.includes("\u001b")))
})

test("overrides may contain ordinary newlines and tabs", () => {
  const result = parseOptions({ ...good, overrides: { low: "one\ntwo\tthree" } })
  assert.ok(result.ok)
  if (result.ok) assert.equal(result.config.overrides.low, "one\ntwo\tthree")
})

test("overrides reject control and formatting characters without echoing them", () => {
  for (const char of ["\u001b", "\u0007", "\u007f", "\u0085", "\u202e", "\u200b", "\u2028"]) {
    const result = parseOptions({ ...good, overrides: { low: `evil${char}tail` } })
    assert.ok(!result.ok, `expected failure for ${JSON.stringify(char)}`)
    if (result.ok) continue
    assert.deepEqual(result.errors, ["overrides.low must not contain control or formatting characters"])
    assert.ok(!result.errors[0].includes(char))
  }
})

test("extraCommands reject control and formatting characters without echoing them", () => {
  for (const char of ["\u001b", "\u0007", "\u007f", "\u0085", "\u202e", "\u200b"]) {
    const result = parseOptions({ ...good, orchestratorRemote: { extraCommands: [`glab api ${char}`] } })
    assert.ok(!result.ok, `expected failure for ${JSON.stringify(char)}`)
    if (result.ok) continue
    assert.deepEqual(result.errors, [
      "orchestratorRemote.extraCommands[0] must not contain control or formatting characters",
    ])
    assert.ok(!result.errors[0].includes(char))
  }
})

test("allowCommands reject control and formatting characters without echoing them", () => {
  for (const char of ["\u001b", "\u0007", "\u007f", "\u0085", "\u202e", "\u200b"]) {
    const result = parseOptions({ ...good, allowCommands: [`npm test ${char}`] })
    assert.ok(!result.ok, `expected failure for ${JSON.stringify(char)}`)
    if (result.ok) continue
    assert.match(result.errors[0], /allowCommands\[0\].*control/)
    assert.ok(!result.errors[0].includes(char))
  }
})
