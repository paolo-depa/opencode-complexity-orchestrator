import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { computeBuildId } from "../../src/buildId.ts"

test("build id is stable, changes with content, and ignores non-ts files", () => {
  const dir = mkdtempSync(join(tmpdir(), "cx-buildid-"))
  try {
    writeFileSync(join(dir, "a.ts"), "export const a = 1")
    const first = computeBuildId(dir)
    assert.match(first, /^[0-9a-f]{8}$/)
    assert.equal(computeBuildId(dir), first)
    writeFileSync(join(dir, "notes.md"), "ignored")
    assert.equal(computeBuildId(dir), first)
    writeFileSync(join(dir, "a.ts"), "export const a = 2")
    assert.notEqual(computeBuildId(dir), first)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("build id covers files in nested subdirectories", () => {
  const dir = mkdtempSync(join(tmpdir(), "cx-buildid-nested-"))
  try {
    mkdirSync(join(dir, "sub", "deep"), { recursive: true })
    writeFileSync(join(dir, "a.ts"), "export const a = 1")
    writeFileSync(join(dir, "sub", "deep", "b.ts"), "export const b = 1")
    const first = computeBuildId(dir)
    assert.match(first, /^[0-9a-f]{8}$/)
    assert.equal(computeBuildId(dir), first)
    writeFileSync(join(dir, "sub", "deep", "b.ts"), "export const b = 2")
    assert.notEqual(computeBuildId(dir), first)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("build id ignores non-ts files in nested directories", () => {
  const dir = mkdtempSync(join(tmpdir(), "cx-buildid-nested-ignore-"))
  try {
    mkdirSync(join(dir, "sub"), { recursive: true })
    writeFileSync(join(dir, "a.ts"), "export const a = 1")
    writeFileSync(join(dir, "sub", "b.ts"), "export const b = 1")
    const first = computeBuildId(dir)
    writeFileSync(join(dir, "sub", "notes.md"), "ignored")
    assert.equal(computeBuildId(dir), first)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("build id depends on the relative path of each file", () => {
  const dir = mkdtempSync(join(tmpdir(), "cx-buildid-rename-"))
  try {
    writeFileSync(join(dir, "a.ts"), "export const a = 1")
    const first = computeBuildId(dir)
    renameSync(join(dir, "a.ts"), join(dir, "b.ts"))
    assert.notEqual(computeBuildId(dir), first)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
