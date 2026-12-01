import { test } from "node:test"
import assert from "node:assert/strict"
import type { Plugin } from "@opencode/plugin"
import { portFromStorage } from "../../src/storagePort.ts"
import type { StoragePort, StoredValue } from "../../src/metrics/types.ts"

// Type-level assertion: the function accepts the real context's storage type unchanged.
const _check: (s: Plugin.Context["storage"]) => StoragePort = portFromStorage
void _check

// ---- Fake storage -------------------------------------------------------------------------------------------

interface ScanOptions {
  readonly prefix: string
  readonly after?: string
  readonly limit?: number
}

interface ScanEntry {
  readonly key: string
  readonly value: unknown
}

interface ScanResult {
  readonly entries: readonly ScanEntry[]
  readonly next?: string
}

type Op = "get" | "set" | "remove" | "scan"

/** In-memory storage holding raw (possibly readonly) JSON, with an optional failing operation. */
function makeFake() {
  const data = new Map<string, unknown>()
  const ops = { get: 0, set: 0, remove: 0, scan: 0 }
  let received: unknown = undefined
  let lastScanOptions: ScanOptions | undefined
  let scanResult: ScanResult = { entries: [] }
  let failing: Op | undefined

  const storage = {
    async get(key: string): Promise<unknown> {
      ops.get += 1
      if (failing === "get") throw new Error("get failed")
      return data.get(key)
    },
    async set(key: string, value: unknown): Promise<void> {
      ops.set += 1
      received = value
      if (failing === "set") throw new Error("set failed")
      data.set(key, value)
    },
    async remove(key: string): Promise<void> {
      ops.remove += 1
      if (failing === "remove") throw new Error("remove failed")
      data.delete(key)
    },
    async scan(options: ScanOptions): Promise<ScanResult> {
      ops.scan += 1
      lastScanOptions = options
      if (failing === "scan") throw new Error("scan failed")
      return scanResult
    },
  }

  return {
    data,
    ops,
    storage,
    received: () => received,
    lastScanOptions: () => lastScanOptions,
    setScanResult: (result: ScanResult): void => {
      scanResult = result
    },
    failWith: (op: Op): void => {
      failing = op
    },
  }
}

type Fake = ReturnType<typeof makeFake>

function portOf(fake: Fake): StoragePort {
  return portFromStorage(fake.storage as unknown as Plugin.Context["storage"])
}

// ---- get ----------------------------------------------------------------------------------------------------

test("get returns undefined for a missing key", async () => {
  const fake = makeFake()
  const port = portOf(fake)
  assert.equal(await port.get("absent"), undefined)
  assert.equal(fake.ops.get, 1)
})

test("get converts nested readonly arrays and objects into fresh mutable copies", async () => {
  const nestedObject = Object.freeze({ b: 2 })
  const nestedArray = Object.freeze([1, nestedObject])
  const stored = Object.freeze({ a: nestedArray, c: "x" })
  const before = JSON.stringify(stored)

  const fake = makeFake()
  fake.data.set("key", stored)
  const port = portOf(fake)

  const value = await port.get("key")
  assert.ok(value !== null && typeof value === "object" && !Array.isArray(value))
  const object = value as { [key: string]: StoredValue }

  // Same shape...
  assert.deepEqual(object, { a: [1, { b: 2 }], c: "x" })
  // ...but a structural copy: every container is a different reference.
  assert.notEqual(value, stored)
  const array = object.a as StoredValue[]
  assert.notEqual(array, nestedArray)
  assert.notEqual(array[1], nestedObject)

  // Mutating the returned value must not touch the fake's stored object.
  array.push(3)
  ;(array[1] as { b: StoredValue }).b = 99
  assert.equal(JSON.stringify(stored), before)
  assert.deepEqual(stored, { a: [1, { b: 2 }], c: "x" })
})

test("get passes null, booleans, numbers and strings through unchanged", async () => {
  const fake = makeFake()
  const port = portOf(fake)
  const cases: Array<[string, StoredValue]> = [
    ["null", null],
    ["true", true],
    ["false", false],
    ["number", 42],
    ["zero", 0],
    ["string", "hello"],
    ["empty", ""],
  ]
  for (const [key, input] of cases) {
    fake.data.set(key, input)
    const value = await port.get(key)
    assert.equal(value, input, `key ${key}`)
    assert.equal(typeof value, typeof input, `key ${key}`)
  }
})

// ---- set / remove -------------------------------------------------------------------------------------------

test("set passes the value through unchanged (same reference reaches the fake)", async () => {
  const fake = makeFake()
  const port = portOf(fake)
  const value: StoredValue = { a: [1, 2], b: "x" }
  await port.set("key", value)
  assert.equal(fake.ops.set, 1)
  assert.equal(fake.received(), value)
  assert.equal(fake.data.get("key"), value)
})

test("remove calls through to the storage", async () => {
  const fake = makeFake()
  fake.data.set("key", 1)
  const port = portOf(fake)
  await port.remove("key")
  assert.equal(fake.ops.remove, 1)
  assert.equal(fake.data.has("key"), false)
})

// ---- scan ---------------------------------------------------------------------------------------------------

test("scan passes prefix, after and limit through to the storage", async () => {
  const fake = makeFake()
  const port = portOf(fake)
  const options: ScanOptions = { prefix: "p/", after: "p/a", limit: 5 }
  await port.scan(options)
  assert.equal(fake.ops.scan, 1)
  assert.equal(fake.lastScanOptions(), options)
  assert.deepEqual(fake.lastScanOptions(), { prefix: "p/", after: "p/a", limit: 5 })
})

test("scan converts entry values to fresh mutable copies and keeps next when present", async () => {
  const nested = Object.freeze({ deep: Object.freeze([1, 2]) })
  const entryValue = Object.freeze({ a: nested, b: true })
  const before = JSON.stringify(entryValue)

  const fake = makeFake()
  fake.setScanResult({ entries: [{ key: "p/1", value: entryValue }], next: "p/1" })
  const port = portOf(fake)

  const result = await port.scan({ prefix: "p/" })
  assert.equal(result.entries.length, 1)
  assert.equal(result.entries[0].key, "p/1")
  assert.deepEqual(result.entries[0].value, { a: { deep: [1, 2] }, b: true })
  assert.notEqual(result.entries[0].value, entryValue)
  assert.equal(result.next, "p/1")

  // Mutating the converted entry does not touch the fake's entry.
  const value = result.entries[0].value as { [key: string]: StoredValue }
  ;(value.a as { deep: StoredValue[] }).deep.push(3)
  assert.equal(JSON.stringify(entryValue), before)
})

test("scan omits next when the storage page has none", async () => {
  const fake = makeFake()
  fake.setScanResult({ entries: [{ key: "p/1", value: 1 }] })
  const port = portOf(fake)
  const result = await port.scan({ prefix: "p/" })
  assert.equal("next" in result, false)
  assert.equal(result.next, undefined)
})

// ---- errors propagate ---------------------------------------------------------------------------------------

test("a rejecting get makes the port reject (no swallowing)", async () => {
  const fake = makeFake()
  fake.failWith("get")
  await assert.rejects(() => portOf(fake).get("key"), /get failed/)
})

test("a rejecting set makes the port reject (no swallowing)", async () => {
  const fake = makeFake()
  fake.failWith("set")
  await assert.rejects(() => portOf(fake).set("key", null), /set failed/)
})

test("a rejecting remove makes the port reject (no swallowing)", async () => {
  const fake = makeFake()
  fake.failWith("remove")
  await assert.rejects(() => portOf(fake).remove("key"), /remove failed/)
})

test("a rejecting scan makes the port reject (no swallowing)", async () => {
  const fake = makeFake()
  fake.failWith("scan")
  await assert.rejects(() => portOf(fake).scan({ prefix: "p/" }), /scan failed/)
})
