import { createHash } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

export function computeBuildId(srcDir: string): string {
  const hash = createHash("sha256")
  for (const name of readdirSync(srcDir).filter((entry) => entry.endsWith(".ts")).sort()) {
    hash.update(name)
    hash.update(readFileSync(join(srcDir, name)))
  }
  return hash.digest("hex").slice(0, 8)
}
