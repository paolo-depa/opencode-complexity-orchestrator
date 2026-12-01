import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { findInstalledSrc, hasComments, isLocalSpec, isOurs, majorVersion, normalizeEntries, parseConfig, stripJsonc } from "../../scripts/lib.ts"

test("stripJsonc keeps strings that look like comments and drops real ones", () => {
  const text = '{ "url": "http://x//y", // note\n "a": 1, /* block */ "b": [1,2,], }'
  assert.deepEqual(parseConfig(text), { url: "http://x//y", a: 1, b: [1, 2] })
  assert.equal(JSON.parse(stripJsonc('{"s":"a\\"//b"}')).s, 'a"//b')
})

test("hasComments tells plain JSON from JSONC with comments", () => {
  assert.equal(hasComments('{ "a": 1 }'), false)
  assert.equal(hasComments('{ "a": 1, }'), false)
  assert.equal(hasComments('{ // hi\n "a": 1 }'), true)
  assert.equal(hasComments('{ /* hi */ "a": 1 }'), true)
})

test("isOurs matches by name, by path and ignores other plugins", () => {
  assert.ok(isOurs("opencode-complexity-orchestrator"))
  assert.ok(isOurs("github:me/opencode-complexity-orchestrator#main"))
  assert.ok(isOurs({ package: "/work/opencode-complexity-orchestrator/", options: {} }, "/work/opencode-complexity-orchestrator"))
  assert.ok(isOurs("/elsewhere/checkout", "/elsewhere/checkout/"))
  assert.ok(!isOurs("some-other-plugin"))
})

test("isLocalSpec", () => {
  for (const spec of ["/a/b", "./a", "../a", "file:///a", "~/a"]) assert.ok(isLocalSpec(spec), spec)
  for (const spec of ["pkg", "@scope/pkg", "github:me/pkg", "git+https://x/y.git"]) assert.ok(!isLocalSpec(spec), spec)
})

test("normalizeEntries leaves one entry, keeps options and every other setting", () => {
  const options = { models: { low: "a/b", medium: "a/c", high: "a/d" } }
  const config = {
    model: "x/y",
    providers: { keep: true },
    plugins: ["other", "opencode-complexity-orchestrator", { package: "github:me/opencode-complexity-orchestrator", options }, "last"],
  }
  const result = normalizeEntries(config, "github:me/opencode-complexity-orchestrator#v2")
  assert.equal(result.found, 2)
  assert.deepEqual(result.options, options)
  assert.deepEqual(result.config.plugins, ["other", { package: "github:me/opencode-complexity-orchestrator#v2", options }, "last"])
  assert.equal(result.config.model, "x/y")
  assert.deepEqual(result.config.providers, { keep: true })
})

test("normalizeEntries adds an entry when there is none, and creates the plugins array if needed", () => {
  const result = normalizeEntries({ model: "x/y" }, "/work/plugin")
  assert.equal(result.found, 0)
  assert.deepEqual(result.config.plugins, ["/work/plugin"])
  assert.equal(result.options, undefined)
})

test("normalizeEntries does not mutate its input", () => {
  const config = { plugins: ["opencode-complexity-orchestrator", "opencode-complexity-orchestrator"] }
  const copy = JSON.stringify(config)
  normalizeEntries(config, "opencode-complexity-orchestrator")
  assert.equal(JSON.stringify(config), copy)
})

test("majorVersion reads the major from the usual --version outputs", () => {
  assert.equal(majorVersion("opencode v2.4.2\n"), 2)
  assert.equal(majorVersion("1.18.2"), 1)
  assert.equal(majorVersion("opencode 10.0"), 10)
  assert.equal(majorVersion("no version here"), undefined)
})

test("findInstalledSrc finds this package's src, not a dependency's", () => {
  const root = mkdtempSync(join(tmpdir(), "cx-cache-"))
  try {
    const modules = join(root, "1700000000", "node_modules")
    mkdirSync(join(modules, "effect", "src"), { recursive: true })
    writeFileSync(join(modules, "effect", "src", "index.ts"), "")
    mkdirSync(join(modules, "@scope", "dep", "src"), { recursive: true })
    mkdirSync(join(modules, "opencode-complexity-orchestrator", "src"), { recursive: true })
    assert.equal(findInstalledSrc(root), join(modules, "opencode-complexity-orchestrator", "src"))
    assert.equal(findInstalledSrc(join(root, "missing")), undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("normalizeEntries restores saved options when the entry lost them (plugin remove deletes the entry)", () => {
  const saved = { models: { low: "a/b", medium: "a/c", high: "a/d" } }
  const bare = normalizeEntries({ plugins: ["github:me/opencode-complexity-orchestrator"] }, "github:me/opencode-complexity-orchestrator", undefined, saved)
  assert.deepEqual(bare.config.plugins, [{ package: "github:me/opencode-complexity-orchestrator", options: saved }])
  const gone = normalizeEntries({ plugins: [] }, "github:me/opencode-complexity-orchestrator", undefined, saved)
  assert.deepEqual(gone.config.plugins, [{ package: "github:me/opencode-complexity-orchestrator", options: saved }])
})

test("options already present win over saved ones", () => {
  const present = { models: { low: "x/1", medium: "x/2", high: "x/3" } }
  const result = normalizeEntries({ plugins: [{ package: "opencode-complexity-orchestrator", options: present }] }, "opencode-complexity-orchestrator", undefined, { models: {} })
  assert.deepEqual(result.options, present)
})
