import { createHash } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"

/**
 * Every `.ts` file under `dir`, recursively, in a deterministic (sorted) depth-first order.
 * The paths are absolute when `dir` is absolute and relative to the caller otherwise.
 */
export function walkTsFiles(dir: string): string[] {
  const files: string[] = []
  const visit = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) visit(full)
      else if (entry.isFile() && entry.name.endsWith(".ts")) files.push(full)
    }
  }
  visit(dir)
  return files
}

// Why: ADR 0004 (ship unbuilt TypeScript sources).
export function computeBuildId(srcDir: string): string {
  const hash = createHash("sha256")
  for (const file of walkTsFiles(srcDir)) {
    hash.update(relative(srcDir, file))
    hash.update(readFileSync(file))
  }
  return hash.digest("hex").slice(0, 8)
}
