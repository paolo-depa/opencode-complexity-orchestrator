import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { walkTsFiles } from "../../src/buildId.ts"

type AdrReference = { number: string; line: number }

// Extract every `ADR NNNN` reference (the word ADR, one space, exactly four digits).
function extractAdrReferences(source: string): AdrReference[] {
  const references: AdrReference[] = []
  const re = /\bADR (\d{4})(?!\d)/g
  let match: RegExpExecArray | null
  while ((match = re.exec(source)) !== null) {
    const line = source.slice(0, match.index).split("\n").length
    references.push({ number: match[1], line })
  }
  return references
}

// True when the ADR's `Status:` line says it is superseded as a whole.
function isSuperseded(adrText: string): boolean {
  const statusLine = adrText.split("\n").find((line) => line.startsWith("Status:"))
  if (statusLine === undefined) return false
  return /^status:\s*superseded\b/i.test(statusLine)
}

test("ADR pointers in src point at existing, not superseded ADRs", () => {
  // Sanity checks: a broken regex must not let this test pass silently.
  assert.deepEqual(
    extractAdrReferences("first line\n// see ADR 0012 for details"),
    [{ number: "0012", line: 2 }],
    "extractor must find a reference with its line number",
  )
  assert.deepEqual(extractAdrReferences("const x = 1 // no pointer here"), [], "extractor must find nothing without the pattern")
  assert.deepEqual(extractAdrReferences("see ADR 12"), [], "extractor must not match a two-digit number")
  assert.equal(isSuperseded("# T\n\nStatus: superseded by [ADR 0011](0011-x.md).\n"), true, "superseded status must be detected")
  assert.equal(isSuperseded("# T\n\nStatus: amended by [ADR 0012](0012-x.md): details\n"), false, "amended is not superseded")
  assert.equal(isSuperseded("# T\n\nStatus: accepted.\n"), false, "accepted is not superseded")

  const adrDir = fileURLToPath(new URL("../../docs/adr", import.meta.url))
  const adrFiles = readdirSync(adrDir).filter((name) => /^\d{4}-.*\.md$/.test(name))
  assert.ok(adrFiles.length > 0, "expected to find ADR files under docs/adr")

  const srcDir = fileURLToPath(new URL("../../src", import.meta.url))
  const files = walkTsFiles(srcDir)
  assert.ok(files.length > 0, "expected to find .ts files under src")

  const problems: string[] = []
  let referenceCount = 0
  for (const file of files) {
    const source = readFileSync(file, "utf8")
    for (const reference of extractAdrReferences(source)) {
      referenceCount++
      const location = `${relative(process.cwd(), file)}:${reference.line}`
      const adrFile = adrFiles.find((name) => name.startsWith(`${reference.number}-`))
      if (adrFile === undefined) {
        problems.push(`${location} points at ADR ${reference.number}, which does not exist in docs/adr`)
        continue
      }
      if (isSuperseded(readFileSync(join(adrDir, adrFile), "utf8"))) {
        problems.push(`${location} points at ADR ${reference.number}, which is superseded (${adrFile})`)
      }
    }
  }
  assert.ok(referenceCount > 0, "expected at least one ADR reference under src")
  if (problems.length > 0) {
    assert.fail(`ADR pointers in src must name existing, current ADRs:\n${problems.join("\n")}`)
  }
})
