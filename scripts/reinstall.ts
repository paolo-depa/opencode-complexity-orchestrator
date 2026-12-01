#!/usr/bin/env node
// Reinstalls the plugin cleanly and proves which version is running.
// Usage: node scripts/reinstall.ts [--spec <package|path>] [--config <file>] [--directory <dir>] [--bin <opencode>] [--restart]
// The opencode binary is looked up on PATH and in the usual install locations unless --bin or OPENCODE_BIN is given.
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { computeBuildId } from "../src/buildId.ts"
import { findInstalledSrc, hasComments, isLocalSpec, majorVersion, modelKey, normalizeEntries, PACKAGE_NAME, parseConfig } from "./lib.ts"

const checkout = resolve(dirname(fileURLToPath(import.meta.url)), "..")

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`)
  return index === -1 ? undefined : process.argv[index + 1]
}
const flag = (name: string) => process.argv.includes(`--${name}`)

function versionOf(candidate: string): number | undefined {
  const result = spawnSync(candidate, ["--version"], { encoding: "utf8" })
  return result.status === 0 ? majorVersion(`${result.stdout}${result.stderr}`) : undefined
}

function resolveBin(): string {
  const explicit = arg("bin") ?? process.env.OPENCODE_BIN
  if (explicit) {
    const major = versionOf(explicit)
    if (major === undefined) throw new Error(`cannot run ${explicit} --version`)
    if (major < 2) throw new Error(`${explicit} is OpenCode ${major}.x; this plugin needs OpenCode 2 or newer`)
    return explicit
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
const bin = resolveBin()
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

function purge(label: string, paths: string[]) {
  for (const path of paths) rmSync(path, { recursive: true, force: true })
  console.log(`  removed ${paths.length} ${label}${paths.length ? `:\n    ${paths.join("\n    ")}` : ""}`)
}

const leftoverFiles = () => [
  ...["agents", "commands", "plugins"].flatMap((folder) =>
    [join(configHome, folder), join(directory, ".opencode", folder)].flatMap((dir) =>
      existsSync(dir) ? readdirSync(dir).filter((name) => name.includes("complexity-") || name.includes(PACKAGE_NAME)).map((name) => join(dir, name)) : [],
    ),
  ),
]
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
    writeFileSync(configFile, `${JSON.stringify(result.config, null, 2)}\n`)
    return result
  }

  let normalized: ReturnType<typeof normalizeEntries>
  try {
    step("Remove the old install and purge leftovers")
    if (!local) opencode(["plugin", "remove", spec], true)
    purge("cached install(s)", cacheInstalls())
    purge("stray agent/command/plugin file(s)", leftoverFiles())

    step("Install")
    if (local) {
      if (!existsSync(join(spec, "package.json"))) throw new Error(`${spec} is not a plugin directory`)
      console.log("  local directory: nothing to install, OpenCode loads it in place")
    } else {
      console.log(opencode(["plugin", "add", spec]).trim().split("\n").map((line) => `  ${line}`).join("\n"))
    }
  } catch (error) {
    restoreEntry()
    console.log("  the config entry and its options were restored after the failure")
    throw error
  }

  step("Normalize the config entry (exactly one, options preserved)")
  normalized = restoreEntry()
  console.log(`  entries before: ${normalized.found}, after: 1, options kept: ${normalized.options ? "yes" : "none set"}`)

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
