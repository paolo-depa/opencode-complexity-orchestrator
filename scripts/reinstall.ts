#!/usr/bin/env node
// Reinstalls the plugin cleanly and proves which version is running.
// Usage: node scripts/reinstall.ts [--spec <package|path>] [--config <file>] [--directory <dir>] [--bin <opencode>] [--restart] [--yes]
// Destructive removals list what will go and ask for confirmation on a terminal; --yes skips the prompt.
// Non-interactive input keeps the old behaviour and removes without prompting (pass --yes to make that explicit).
// The opencode binary is looked up on PATH and in the usual install locations unless --bin or OPENCODE_BIN is given.
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, statSync, utimesSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { createInterface } from "node:readline/promises"
import { fileURLToPath } from "node:url"
import { computeBuildId } from "../src/buildId.ts"
import { findInstalledSrc, hasComments, isLocalSpec, leftoverPaths, modelKey, normalizeEntries, PACKAGE_NAME, parseConfig, removeIfConfirmed, writeFileAtomic } from "./lib.ts"
import { resolveBin } from "./bin.ts"

const checkout = resolve(dirname(fileURLToPath(import.meta.url)), "..")

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`)
  return index === -1 ? undefined : process.argv[index + 1]
}
const flag = (name: string) => process.argv.includes(`--${name}`)

const bin = resolveBin(arg("bin"))
const directory = resolve(arg("directory") ?? process.cwd())
const configHome = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "opencode")
const cacheHome = join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "opencode")
const configFile = arg("config") ?? ["opencode.jsonc", "opencode.json"].map((name) => join(configHome, name)).find(existsSync) ?? join(configHome, "opencode.jsonc")

type Check = { ok: boolean; label: string; detail?: string }
const checks: Check[] = []
const check = (ok: boolean, label: string, detail?: string) => {
  checks.push({ ok, label, detail })
  console.log(`${ok ? "  ok  " : " FAIL "} ${label}${detail ? `: ${detail}` : ""}`)
}
const step = (text: string) => console.log(`\n== ${text}`)

function opencode(args: string[], allowFailure = false): string {
  try {
    return execFileSync(bin, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  } catch (error: any) {
    if (error.code === "ENOENT") throw new Error(`cannot run ${bin}: not found. Pass --bin <path> or set OPENCODE_BIN.`)
    if (allowFailure) return String(error.stdout ?? "") + String(error.stderr ?? "")
    throw new Error(`${bin} ${args.join(" ")} failed: ${String(error.stderr ?? error.message).trim()}`)
  }
}

function find(root: string, test: (name: string, path: string) => boolean, depth = 4): string[] {
  if (!existsSync(root) || depth < 0) return []
  const hits: string[] = []
  for (const name of readdirSync(root)) {
    const path = join(root, name)
    if (test(name, path)) {
      hits.push(path)
      continue
    }
    if (statSync(path).isDirectory()) hits.push(...find(path, test, depth - 1))
  }
  return hits
}

async function confirmRemoval(label: string, paths: string[]): Promise<boolean> {
  console.log(`  ${paths.length} ${label} to remove:\n    ${paths.join("\n    ")}`)
  if (flag("yes")) return true
  if (!process.stdin.isTTY) {
    console.log("  non-interactive input: removing without a prompt (pass --yes to confirm explicitly)")
    return true
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  try {
    return /^y(es)?$/i.test((await rl.question("  remove them? [y/N] ")).trim())
  } finally {
    rl.close()
  }
}

async function purge(label: string, paths: string[]) {
  if (paths.length === 0) {
    console.log(`  removed 0 ${label}`)
    return
  }
  const confirmed = await confirmRemoval(label, paths)
  const removed = removeIfConfirmed(paths, () => confirmed)
  if (removed.length === 0) {
    console.log(`  kept ${paths.length} ${label}: not confirmed`)
    return
  }
  console.log(`  removed ${removed.length} ${label}:\n    ${removed.join("\n    ")}`)
}

const leftoverFiles = () => leftoverPaths(configHome, directory)
const cacheInstalls = () => find(cacheHome, (name) => name.includes(PACKAGE_NAME))

function agents(): any[] {
  const query = `/api/agent?location%5Bdirectory%5D=${encodeURIComponent(directory)}`
  return JSON.parse(opencode(["api", "get", query])).data
}

async function main() {
  step(`Config: ${configFile}`)
  if (!existsSync(configFile)) throw new Error(`config file not found: ${configFile}`)
  const text = readFileSync(configFile, "utf8")
  if (hasComments(text)) throw new Error("the config contains comments; this script would drop them. Edit it by hand, or remove the comments first.")
  let config = parseConfig(text)

  const before = normalizeEntries(config, "placeholder", checkout)
  const savedOptions = before.options
  const existing = (Array.isArray(config.plugins) ? config.plugins : []).find((entry: any) => (typeof entry === "string" ? entry : entry.package).includes(PACKAGE_NAME) || (typeof entry === "string" ? entry : entry.package) === checkout)
  const spec = arg("spec") ?? (existing ? (typeof existing === "string" ? existing : existing.package) : checkout)
  const local = isLocalSpec(spec)
  console.log(`  spec: ${spec} (${local ? "local directory" : "package"}), plugin entries found: ${before.found}`)

  const restoreEntry = () => {
    const current = parseConfig(readFileSync(configFile, "utf8"))
    const result = normalizeEntries(current, spec, checkout, savedOptions)
    writeFileAtomic(configFile, `${JSON.stringify(result.config, null, 2)}\n`)
    return result
  }

  let normalized: ReturnType<typeof normalizeEntries>
  if (local) {
    // Validate before touching anything so a bad directory changes nothing.
    if (!existsSync(join(spec, "package.json"))) throw new Error(`${spec} is not a plugin directory`)

    // Point the config at the local directory first, then purge; otherwise OpenCode's
    // background installer re-fetches the package while the entry still names it.
    step("Normalize the config entry (exactly one, options preserved)")
    normalized = restoreEntry()
    console.log(`  entries before: ${normalized.found}, after: 1, options kept: ${normalized.options ? "yes" : "none set"}`)

    step("Remove the old install and purge leftovers")
    await purge("cached install(s)", cacheInstalls())
    await purge("stray agent/command/plugin file(s)", leftoverFiles())

    step("Install")
    console.log("  local directory: nothing to install, OpenCode loads it in place")
  } else {
    try {
      step("Remove the old install and purge leftovers")
      opencode(["plugin", "remove", spec], true)
      await purge("cached install(s)", cacheInstalls())
      await purge("stray agent/command/plugin file(s)", leftoverFiles())

      step("Install")
      console.log(opencode(["plugin", "add", spec]).trim().split("\n").map((line) => `  ${line}`).join("\n"))
    } catch (error) {
      restoreEntry()
      console.log("  the config entry and its options were restored after the failure")
      throw error
    }

    step("Normalize the config entry (exactly one, options preserved)")
    normalized = restoreEntry()
    console.log(`  entries before: ${normalized.found}, after: 1, options kept: ${normalized.options ? "yes" : "none set"}`)
  }

  step("Reload")
  if (flag("restart")) {
    console.log("  restarting the background service (running sessions end)")
    opencode(["service", "restart"], true)
  } else if (local) {
    const entry = join(spec, "src", "index.ts")
    const now = new Date()
    utimesSync(entry, now, now)
    console.log("  touched src/index.ts so the server reloads it")
  }

  step("Verify")
  const srcDir = local ? join(spec, "src") : cacheInstalls().map((path) => findInstalledSrc(path)).find(Boolean)
  const expected = srcDir && existsSync(srcDir) ? computeBuildId(srcDir) : undefined

  let found: any[] = []
  let running: string | undefined
  for (let attempt = 0; attempt < 20; attempt++) {
    found = agents().filter((agent) => agent.id.startsWith("complexity-"))
    running = found.find((agent) => agent.id === "complexity-orchestrator")?.description.match(/\[build (\w+)\]/)?.[1]
    if (running && running === expected) break
    await new Promise((done) => setTimeout(done, 2000))
  }

  const orchestrator = found.find((agent) => agent.id === "complexity-orchestrator")
  const setupNeeded = Boolean(orchestrator?.description.startsWith("SETUP NEEDED"))
  const final = parseConfig(readFileSync(configFile, "utf8"))
  const entriesNow = (Array.isArray(final.plugins) ? final.plugins : []).filter((entry: any) => (typeof entry === "string" ? entry : entry.package).includes(PACKAGE_NAME) || (typeof entry === "string" ? entry : entry.package) === checkout)

  check(entriesNow.length === 1, "exactly one plugin entry in the config", `${entriesNow.length}`)
  check(leftoverFiles().length === 0, "no stray agent, command or plugin files", leftoverFiles().join(", ") || undefined)
  if (local) {
    // Give the background installer a moment to stop re-fetching before failing the check.
    for (let attempt = 0; attempt < 5 && cacheInstalls().length > 0; attempt++) {
      await new Promise((done) => setTimeout(done, 2000))
    }
  }
  const installs = cacheInstalls()
  check(local ? installs.length === 0 : installs.length === 1, local ? "no cached package copies" : "exactly one cached package copy", `${installs.length}`)
  check(Boolean(orchestrator), "orchestrator is registered")
  if (setupNeeded) {
    const problems = String(orchestrator?.system ?? "").split("Problems found:")[1]?.split("Tell the user")[0]?.trim()
    check(false, "plugin is configured", `SETUP NEEDED. Problems:\n${problems}`)
  } else {
    const tiers = ["low", "medium", "high"].map((tier) => found.find((agent) => agent.id === `complexity-${tier}`))
    check(tiers.every(Boolean), "three tiers are registered")
    const options = (normalized.options ?? {}) as { models?: Record<string, string>; orchestratorModel?: string }
    for (const [index, tier] of ["low", "medium", "high"].entries()) {
      const wanted = options.models?.[tier]
      if (wanted) check(modelKey(tiers[index]?.model) === wanted, `${tier} is bound to ${wanted}`, modelKey(tiers[index]?.model))
    }
  }
  check(expected !== undefined && running === expected, "running build matches the files on disk", `disk=${expected ?? "unknown"} running=${running ?? "none"}`)

  const failed = checks.filter((item) => !item.ok)
  console.log(`\n${failed.length === 0 ? "PASS" : "FAIL"}: ${checks.length - failed.length}/${checks.length} checks${failed.length ? ` (failed: ${failed.map((item) => item.label).join("; ")})` : ""}`)
  process.exit(failed.length === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error(`\nFAIL: ${error.message}`)
  process.exit(1)
})
