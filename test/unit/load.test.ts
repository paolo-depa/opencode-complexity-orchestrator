import { test } from "node:test"
import assert from "node:assert/strict"
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

type Violation = { line: number; specifier: string }

function isAllowedSpecifier(specifier: string): boolean {
  return specifier.startsWith("node:") || specifier.startsWith("./") || specifier.startsWith("../")
}

// True when every member of a brace list is marked `type` (e.g. `{ type A, type B }`).
function braceMembersAreTypeOnly(braceText: string): boolean {
  const inner = braceText.replace(/^\s*\{/, "").replace(/\}\s*$/, "")
  const members = inner
    .split(",")
    .map((member) => member.trim())
    .filter((member) => member.length > 0)
  return members.length > 0 && members.every((member) => /^type\s/.test(member))
}

// Decide whether a collected import/export statement is type-only, so its specifier
// need not resolve at runtime.
function isTypeOnlyStatement(statement: string): boolean {
  const trimmed = statement.trim()
  if (/^(?:import|export)\s+type\b/.test(trimmed)) return true
  const match = /^(?:import|export)\s+([\s\S]*?)\s+from\s+["']/.exec(trimmed)
  if (!match) return false
  const clause = match[1].trim()
  // `import * as ns from "x"` and `import ns from "x"` are value bindings.
  if (/^\*\s+as\s+/.test(clause)) return false
  if (/^\{[\s\S]*\}$/.test(clause)) return braceMembersAreTypeOnly(clause)
  return false
}

function startsValueImport(trimmed: string): boolean {
  return /^import\b/.test(trimmed) && !/^import\s*\(/.test(trimmed) && !/^import\s*\./.test(trimmed)
}

// Only `export ... from "x"` re-exports are value statements; `export function`, `export const`
// and other declarations are not module specifiers.
function startsReExport(trimmed: string): boolean {
  return /^export\s+(?:type\s+)?(?:\{|\*)/.test(trimmed)
}

function scanStatic(source: string): Violation[] {
  const violations: Violation[] = []
  const lines = source.split("\n")
  const fromRe = /\bfrom\s*(["'])([^"']+)\1/
  let i = 0
  while (i < lines.length) {
    const trimmed = lines[i].trimStart()
    const isImport = startsValueImport(trimmed)
    const isExport = startsReExport(trimmed)
    if (!isImport && !isExport) {
      i++
      continue
    }
    const startLine = i + 1
    if (isImport) {
      // Side-effect import: `import "x"`.
      const sideEffect = /^import\s*(["'])([^"']+)\1/.exec(trimmed)
      if (sideEffect) {
        const specifier = sideEffect[2]
        if (!isAllowedSpecifier(specifier)) violations.push({ line: startLine, specifier })
        i++
        continue
      }
    }
    // A statement may span several lines, e.g. a multi-line brace list.
    let text = lines[i]
    let j = i
    while (!fromRe.test(text) && j < lines.length - 1) {
      j++
      text += "\n" + lines[j]
    }
    const match = fromRe.exec(text)
    if (!match) {
      i = j + 1
      continue
    }
    const specifier = match[2]
    if (!isTypeOnlyStatement(text) && !isAllowedSpecifier(specifier)) {
      violations.push({ line: startLine, specifier })
    }
    i = j + 1
  }
  return violations
}

function scanDynamic(source: string): Violation[] {
  const violations: Violation[] = []
  const re = /\bimport\s*\(\s*(["'])([^"']+)\1\s*\)/g
  let match: RegExpExecArray | null
  while ((match = re.exec(source)) !== null) {
    const specifier = match[2]
    if (!isAllowedSpecifier(specifier)) {
      const line = source.slice(0, match.index).split("\n").length
      violations.push({ line, specifier })
    }
  }
  return violations
}

function scanSource(source: string): Violation[] {
  return [...scanStatic(source), ...scanDynamic(source)].sort((a, b) => a.line - b.line)
}

function walkTsFiles(dir: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...walkTsFiles(full))
    else if (entry.isFile() && entry.name.endsWith(".ts")) files.push(full)
  }
  return files
}

function findNodeModulesAncestor(start: string): string | undefined {
  let dir = resolve(start)
  for (;;) {
    if (existsSync(join(dir, "node_modules"))) return dir
    const parent = dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

test("the plugin loads from a copy of src with no node_modules", async (t) => {
  const srcDir = fileURLToPath(new URL("../../src", import.meta.url))
  const temp = mkdtempSync(join(tmpdir(), "cx-load-test-"))
  try {
    const ancestor = findNodeModulesAncestor(temp)
    if (ancestor) {
      t.skip(`temporary directory ${temp} has a node_modules ancestor at ${ancestor}; cannot verify a dependency-free load`)
      return
    }
    const copy = join(temp, "src")
    cpSync(srcDir, copy, { recursive: true })
    const mod = await import(pathToFileURL(join(copy, "index.ts")).href)
    const plugin = mod.default
    assert.equal(typeof plugin, "object", "default export must be an object")
    assert.ok(plugin !== null, "default export must not be null")
    assert.equal(plugin.id, "opencode-complexity-orchestrator", "default export must declare the plugin id")
    assert.equal(typeof plugin.setup, "function", "default export must expose a setup function")
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})

test("no source file has a runtime dependency", () => {
  // Sanity check: the scanner must actually detect real runtime dependencies, otherwise a
  // broken regex would let this test pass silently.
  assert.ok(scanSource('import { Plugin } from "@opencode/plugin"').length > 0, "scanner must flag a value import from a package")
  assert.ok(scanSource('import x from "effect"').length > 0, "scanner must flag a default value import from a package")
  assert.equal(scanSource('import type { Plugin } from "@opencode/plugin"').length, 0, "scanner must ignore `import type`")
  assert.equal(scanSource('import { type A } from "@opencode/plugin"').length, 0, "scanner must ignore a single type-only member")
  assert.equal(
    scanSource('import { type A, type B } from "@opencode/plugin"').length,
    0,
    "scanner must ignore an all-type member list",
  )
  assert.equal(
    scanSource('import {\n  A,\n  type B,\n} from "effect"').length,
    1,
    "scanner must flag a multi-line value import",
  )
  assert.equal(
    scanSource('import {\n  type A,\n  type B,\n} from "effect"').length,
    0,
    "scanner must ignore a multi-line type-only import",
  )
  assert.equal(scanSource('export { x } from "effect"').length, 1, "scanner must flag `export ... from`")
  assert.equal(scanSource('export type { X } from "effect"').length, 0, "scanner must ignore `export type ... from`")
  assert.equal(scanSource('const m = await import("effect")').length, 1, "scanner must flag a dynamic package import")
  assert.equal(scanSource('const m = await import("node:fs")').length, 0, "scanner must allow a dynamic builtin import")

  const srcDir = fileURLToPath(new URL("../../src", import.meta.url))
  const files = walkTsFiles(srcDir)
  assert.ok(files.length > 0, "expected to find .ts files under src")

  const problems: string[] = []
  for (const file of files) {
    const source = readFileSync(file, "utf8")
    for (const violation of scanSource(source)) {
      problems.push(`${relative(process.cwd(), file)}:${violation.line} imports "${violation.specifier}"`)
    }
  }
  if (problems.length > 0) {
    assert.fail(`runtime dependencies must be Node builtins or relative paths:\n${problems.join("\n")}`)
  }
})
