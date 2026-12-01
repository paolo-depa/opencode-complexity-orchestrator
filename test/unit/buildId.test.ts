import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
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
