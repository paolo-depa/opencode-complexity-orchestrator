import { test } from "node:test"
import assert from "node:assert/strict"
import { printable } from "../../src/text.ts"

function chars(from: number, to: number): string {
  let out = ""
  for (let code = from; code <= to; code++) out += String.fromCharCode(code)
  return out
}

test("ordinary printable text is unchanged", () => {
  const text = "Hello, world! 123 ≥ — café `code` provider/model#variant"
  assert.equal(printable(text), text)
})

test("every C0 control becomes one '?'", () => {
  assert.equal(printable(chars(0x00, 0x1f)), "?".repeat(0x20))
})

test("ESC, BEL and a bidi override in a real vector are replaced, never deleted", () => {
  const input = "probe/low\u001b[2J\u0007\u202e-evil"
  const out = printable(input)
  assert.equal(out, "probe/low?[2J??-evil")
  assert.equal(out.length, input.length)
})

test("DEL becomes '?'", () => {
  assert.equal(printable("a\u007fb"), "a?b")
})

test("every C1 control becomes one '?'", () => {
  assert.equal(printable(chars(0x80, 0x9f)), "?".repeat(0x20))
})

test("line and paragraph separators become '?'", () => {
  assert.equal(printable("a\u2028b\u2029c"), "a?b?c")
})

test("the Arabic letter mark and zero-width controls become '?'", () => {
  assert.equal(printable("\u061c"), "?")
  assert.equal(printable(chars(0x200b, 0x200f)), "?????")
})

test("bidi embeddings, overrides and isolates become '?'", () => {
  assert.equal(printable(chars(0x202a, 0x202e)), "?????")
  assert.equal(printable(chars(0x2066, 0x2069)), "????")
})

test("word joiner, invisible operators and BOM become '?'", () => {
  assert.equal(printable(chars(0x2060, 0x2064)), "?????")
  assert.equal(printable("\ufeff"), "?")
})

test("one '?' per character, never a silent deletion", () => {
  const input = "\u0000\u001b\u0007\u007f\u0085\u2028\u202e\u200b\ufeff"
  assert.equal(printable(input), "?".repeat(input.length))
})
