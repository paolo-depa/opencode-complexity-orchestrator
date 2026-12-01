import { spawnSync } from "node:child_process"
import { homedir } from "node:os"
import { join } from "node:path"
import { majorVersion } from "./lib.ts"

function versionOf(candidate: string): number | undefined {
  const result = spawnSync(candidate, ["--version"], { encoding: "utf8" })
  return result.status === 0 ? majorVersion(`${result.stdout}${result.stderr}`) : undefined
}

export function resolveBin(explicit?: string): string {
  const chosen = explicit ?? process.env.OPENCODE_BIN
  if (chosen) {
    const major = versionOf(chosen)
    if (major === undefined) throw new Error(`cannot run ${chosen} --version`)
    if (major < 2) throw new Error(`${chosen} is OpenCode ${major}.x; this plugin needs OpenCode 2 or newer`)
    return chosen
  }
  const candidates = ["opencode", join(homedir(), ".opencode", "bin", "opencode"), "/opt/OpenCode/resources/opencode-cli", "/Applications/OpenCode.app/Contents/Resources/opencode-cli"]
  const seen = candidates.map((candidate) => ({ candidate, major: versionOf(candidate) })).filter((entry) => entry.major !== undefined)
  const found = seen.find((entry) => (entry.major as number) >= 2)
  if (!found) {
    const older = seen.map((entry) => `${entry.candidate} (version ${entry.major}.x)`).join(", ")
    throw new Error(`could not find an OpenCode 2 binary${older ? `; found only: ${older}` : ""}. Pass --bin <path> or set OPENCODE_BIN.`)
  }
  console.log(`using ${found.candidate}`)
  return found.candidate
}
