#!/usr/bin/env node
/*
 * Live check: compares the permission matching of the RUNNING OpenCode server with the resolver
 * the unit tests use, for the four agents this plugin registers.
 *
 * HOW TO RUN IT (needs a LOCAL OpenCode 2 server already running from this checkout; no network
 * is used and no model tokens are spent):
 *
 *   node test/e2e/permissions.ts
 *   node test/e2e/permissions.ts --bin "$OPENCODE_BIN" [--config <file>]
 *
 * `test/e2e/run.sh` locates the binary the same way (OPENCODE_BIN, then `opencode` and the usual
 * install paths) and checks the same running build; this script only exercises permissions. The
 * server must load THIS checkout's build; otherwise the script stops with exit code 2 and points
 * at `node scripts/reinstall.ts`.
 *
 * It never prompts a model: it creates one throwaway session in a scratch git repository and asks
 * the server to evaluate permission requests directly.
 *
 * The orchestrator samples are pre-split with `subCommands`, because permission.create takes
 * the resource text directly and does NOT run OpenCode's shell scanner. This exercises the
 * matching engine and the registered rules.
 *
 * The worker tiers register only the base policy plus the two structural denies (subagent, job
 * tool), so the tier samples assert that the HOST DEFAULTS reach them: ordinary shell commands,
 * network commands and credential paths resolve to "allow", while the `.env` read asks and the
 * two structural denies keep their effects.
 *
 * This script asks the permission API only and never executes a command, so samples that would
 * delete or write files, change git state, read credentials or reach a network are safe here.
 *
 * Any divergence between the LIVE effect and the unit resolvers is printed as a DIVERGENCE list;
 * it is never hidden or auto-corrected.
 */
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, join, resolve as resolvePath } from "node:path"
import { fileURLToPath } from "node:url"
import { isDeepStrictEqual } from "node:util"
import { computeBuildId } from "../../src/buildId.ts"
import { parseOptions, type Config } from "../../src/config.ts"
import { AGENT_IDS, orchestratorPermissions, tierPermissions, type Rule } from "../../src/permissions.ts"
import { resolveBin } from "../../scripts/bin.ts"
import { isOurs, PACKAGE_NAME, parseConfig } from "../../scripts/lib.ts"
import { resolve, resolveCommand, subCommands } from "../helpers/resolve.ts"
import { rulesByAction, firstActionDifference } from "../helpers/rules.ts"
import { DEFAULT_ALLOWANCE, EDIT_SAMPLES, READ_SAMPLES, SHELL_SAMPLES, TOOL_SAMPLES } from "../helpers/samples.ts"

const checkout = resolvePath(dirname(fileURLToPath(import.meta.url)), "../..")
const AGENT_ORDER = [AGENT_IDS.orchestrator, AGENT_IDS.low, AGENT_IDS.medium, AGENT_IDS.high]

/**
 * Per-tier samples: the tiers register no rules of their own beyond the base policy and the two
 * structural denies, so these assert that the host defaults and the base policy reach them.
 */
const TIER_DEFAULT_SAMPLES: readonly { label: string; action: string; resource: string; expect: Effect }[] = [
  { label: "shell-default", action: "shell", resource: "git status", expect: "allow" },
  { label: "shell-package-manager", action: "shell", resource: "npm test", expect: "allow" },
  { label: "shell-network", action: "shell", resource: "curl https://example.com", expect: "allow" },
  { label: "shell-remote-write", action: "shell", resource: "git push origin main", expect: "allow" },
  { label: "read-default", action: "read", resource: "/home/u/project/README.md", expect: "allow" },
  { label: "read-env", action: "read", resource: "/home/u/project/.env", expect: "ask" },
  { label: "read-env-example", action: "read", resource: "/home/u/project/.env.example", expect: "allow" },
  { label: "read-credential", action: "read", resource: "/home/u/.ssh/id_rsa", expect: "allow" },
]

type Effect = "allow" | "deny" | "ask"

/** A failed precondition: the run cannot say anything about the permission rules (exit 2). */
class Precondition extends Error {}

function need(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Precondition(message)
}

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`)
  return index === -1 ? undefined : process.argv[index + 1]
}

function defaultConfigFile(): string {
  const configHome = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "opencode")
  return ["opencode.jsonc", "opencode.json"].map((name) => join(configHome, name)).find(existsSync) ?? join(configHome, "opencode.jsonc")
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

let bin = ""

interface CliResult {
  status: number | null
  stdout: string
  stderr: string
}

/** Runs the CLI synchronously. With allowFailure a non-zero exit is returned, not thrown. */
function run(args: string[], options: { cwd?: string; allowFailure?: boolean } = {}): CliResult {
  const result = spawnSync(bin, args, { encoding: "utf8", cwd: options.cwd })
  if (result.error) throw new Error(`cannot run ${bin}: ${result.error.message}`)
  if (result.status !== 0 && !options.allowFailure) {
    const detail = (result.stderr || result.stdout || "").trim()
    throw new Error(`${bin} ${args.join(" ")} failed (exit ${result.status})${detail ? `: ${detail}` : ""}`)
  }
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" }
}

function apiJson(method: "get" | "post" | "delete", path: string, body?: unknown): any {
  const args = ["api", method, path]
  if (body !== undefined) args.push("--data", JSON.stringify(body))
  const result = run(args)
  if (result.stdout.trim() === "") return undefined
  try {
    return JSON.parse(result.stdout)
  } catch {
    throw new Error(`the server returned invalid JSON for ${method} ${path}: ${result.stdout.slice(0, 300)}`)
  }
}

const locationQuery = (directory: string) => `location%5Bdirectory%5D=${encodeURIComponent(directory)}`

/** Creates a scratch git repository (one commit) in the OS temp directory. */
function makeScratchRepo(): string {
  const directory = mkdtempSync(join(tmpdir(), "cx-permissions-"))
  try {
    const git = (args: string[]) => {
      const result = spawnSync("git", args, { cwd: directory, encoding: "utf8" })
      if (result.error) throw new Precondition(`cannot run git: ${result.error.message}`)
      if (result.status !== 0) throw new Precondition(`git ${args.join(" ")} failed: ${(result.stderr || "").trim()}`)
    }
    git(["init", "-q", "."])
    git(["config", "user.email", "cx-permissions@example.invalid"])
    git(["config", "user.name", "cx permissions test"])
    writeFileSync(join(directory, "README.md"), "# Scratch repository for the permission check\n")
    git(["add", "-A"])
    git(["commit", "-qm", "init"])
    return directory
  } catch (error) {
    rmSync(directory, { recursive: true, force: true })
    throw error
  }
}

async function fetchAgents(directory: string): Promise<any[]> {
  const result = run(["api", "get", `/api/agent?${locationQuery(directory)}`], { allowFailure: true })
  if (result.status !== 0) return []
  try {
    const parsed = JSON.parse(result.stdout)
    return Array.isArray(parsed.data) ? parsed.data : []
  } catch {
    return []
  }
}

/**
 * Polls for up to ~30 s. Stops as soon as all four agents exist, or as soon as the orchestrator
 * reports SETUP NEEDED (then no tiers will ever appear without a config fix).
 */
async function waitForAgents(directory: string): Promise<any[]> {
  const deadline = Date.now() + 30_000
  while (true) {
    const agents = await fetchAgents(directory)
    const orchestrator = agents.find((agent) => agent.id === AGENT_IDS.orchestrator)
    if (String(orchestrator?.description ?? "").startsWith("SETUP NEEDED")) return agents
    const ids = new Set(agents.map((agent) => agent.id))
    if (AGENT_ORDER.every((id) => ids.has(id))) return agents
    if (Date.now() >= deadline) return agents
    await sleep(1500)
  }
}

function combineEffects(effects: readonly Effect[]): Effect {
  if (effects.includes("deny")) return "deny"
  if (effects.includes("ask")) return "ask"
  return "allow"
}

/** Every sub-command to evaluate for one command line (the scanner is not run by the API). */
function shellResources(command: string): string[] {
  const parts = subCommands(command)
  return parts.length > 0 ? parts : [command.trim()]
}



async function execute(): Promise<number> {
  try {
    bin = resolveBin(arg("bin"))
  } catch (error) {
    throw new Precondition(error instanceof Error ? error.message : String(error))
  }

  const scratch = makeScratchRepo()
  let sessionId: string | undefined
  let total = 0
  let failed = 0
  /** Live-vs-unit differences, printed as a list at the end and never auto-corrected. */
  const divergences: string[] = []

  const result = (ok: boolean, line: string) => {
    total++
    if (!ok) failed++
    console.log(`${ok ? "PASS" : "FAIL"} ${line}`)
  }

  const sample = (action: string, text: string, server: Effect, resolver: Effect, label?: string) => {
    const ok = server === resolver && (label === undefined || label === resolver)
    const labelText = label === undefined ? "" : ` label=${label}`
    result(ok, `${action.padEnd(5)} server=${server} resolver=${resolver}${labelText}  ${text}`)
    if (server !== resolver) divergences.push(`${action}${label === undefined ? "" : ` ${label}`} ${text}: live=${server} unit=${resolver}`)
  }

  /** Evaluates resources one by one (so `ask` requests can be closed at once) and combines. */
  const evaluate = (agentId: string, action: string, resources: string[]): Effect => {
    need(sessionId !== undefined, "no throwaway session was created")
    const effects: Effect[] = []
    for (const resource of resources) {
      const response = apiJson("post", `/api/session/${sessionId}/permission`, { action, resources: [resource], agent: agentId })
      const effect = response?.data?.effect
      need(effect === "allow" || effect === "deny" || effect === "ask", `unexpected permission response for ${action} ${resource}: ${JSON.stringify(response)}`)
      if (effect === "ask") {
        // An ask creates a pending request; close it before moving on.
        apiJson("post", `/api/session/${sessionId}/permission/${response.data.id}/reply`, { decision: "reject" })
      }
      effects.push(effect)
    }
    return combineEffects(effects)
  }

  try {
    // (b) The global config (or --config) must have one entry for this plugin with usable options.
    const configFile = arg("config") ?? defaultConfigFile()
    need(existsSync(configFile), `config file not found: ${configFile}`)
    let raw: Record<string, any>
    try {
      raw = parseConfig(readFileSync(configFile, "utf8"))
    } catch (error) {
      throw new Precondition(`cannot parse ${configFile}: ${error instanceof Error ? error.message : String(error)}`)
    }
    const plugins: any[] = Array.isArray(raw.plugins) ? raw.plugins : []
    const entry = plugins.find((candidate) => isOurs(candidate, checkout))
    need(entry !== undefined, `no ${PACKAGE_NAME} plugin entry in ${configFile}; run \`node scripts/reinstall.ts\` to install this checkout`)
    const options = typeof entry === "string" ? undefined : entry.options
    const parsed = parseOptions(options)
    if (!parsed.ok) throw new Precondition(`plugin options in ${configFile} are invalid:\n- ${parsed.errors.join("\n- ")}`)
    const config: Config = parsed.config

    // (c) The server must be running this checkout, otherwise the comparison is meaningless.
    console.log(`config: ${configFile}`)
    const agents = await waitForAgents(scratch)
    const expectedBuild = computeBuildId(join(checkout, "src"))
    const orchestrator = agents.find((agent) => agent.id === AGENT_IDS.orchestrator)
    const description = String(orchestrator?.description ?? "")
    const runningBuild = description.match(/\[build (\w+)\]/)?.[1]
    if (!orchestrator || description.startsWith("SETUP NEEDED") || runningBuild !== expectedBuild) {
      console.log("FAIL: the running server is not running this checkout's build of the plugin")
      console.log(`  this checkout: ${expectedBuild}`)
      console.log(`  running:       ${runningBuild ?? "none"}`)
      if (description.startsWith("SETUP NEEDED")) {
        const problems = String(orchestrator?.system ?? "").split("Problems found:")[1]?.split("Tell the user")[0]?.trim()
        console.log(`  SETUP NEEDED problems:${problems ? `\n${problems.split("\n").map((line) => `    ${line.trim()}`).join("\n")}` : " see the agent's system prompt"}`)
      }
      console.log("  the usual cause is another build loaded from the global plugin config;")
      console.log("  run `node scripts/reinstall.ts` so the global entry points at this checkout, then retry")
      return 2
    }

    for (const id of AGENT_ORDER) {
      need(agents.some((agent) => agent.id === id), `agent ${id} is not registered; the plugin may be misconfigured`)
    }

    // (d) Wiring check: the server's registered rules must be the rules this checkout produces.
    const expected: Record<string, Rule[]> = {
      [AGENT_IDS.orchestrator]: orchestratorPermissions(config.orchestratorRemote),
      [AGENT_IDS.low]: tierPermissions(),
      [AGENT_IDS.medium]: tierPermissions(),
      [AGENT_IDS.high]: tierPermissions(),
    }

    console.log("\n== wiring: server permissions vs this checkout's rules")
    for (const id of AGENT_ORDER) {
      const agent = agents.find((candidate) => candidate.id === id)
      const difference = firstActionDifference(rulesByAction(expected[id]), rulesByAction(agent.permissions ?? []), ["browser", "skill"])
      result(difference === undefined, `wiring ${id}${difference ? ` - ${difference}` : ""}`)
    }

    // (e) Create one throwaway session and compare the engine's effects with the resolver's.
    const created = apiJson("post", "/api/session", { title: "cx-permissions-e2e", location: { directory: scratch } })
    sessionId = created?.data?.id
    need(typeof sessionId === "string" && sessionId !== "", `could not create a session: ${JSON.stringify(created)}`)

    const orchestratorRules = expected[AGENT_IDS.orchestrator]
    const withLabels = isDeepStrictEqual(config.orchestratorRemote, DEFAULT_ALLOWANCE)
    console.log(`\n== ${AGENT_IDS.orchestrator}`)
    for (const [label, commands] of Object.entries(SHELL_SAMPLES)) {
      for (const command of commands) {
        const server = evaluate(AGENT_IDS.orchestrator, "shell", shellResources(command))
        sample("shell", command, server, resolveCommand(orchestratorRules, command), withLabels ? label : undefined)
      }
    }
    for (const [label, paths] of Object.entries(READ_SAMPLES)) {
      for (const path of paths) {
        const server = evaluate(AGENT_IDS.orchestrator, "read", [path])
        sample("read", path, server, resolve(orchestratorRules, "read", path), withLabels ? label : undefined)
      }
    }
    for (const [label, paths] of Object.entries(EDIT_SAMPLES)) {
      for (const path of paths) {
        const server = evaluate(AGENT_IDS.orchestrator, "edit", [path])
        sample("edit", path, server, resolve(orchestratorRules, "edit", path), withLabels ? label : undefined)
      }
    }

    // The tiers register only the base policy plus the two structural denies; these samples
    // assert that the host defaults and the base policy reach them unchanged.
    for (const tier of ["low", "medium", "high"] as const) {
      const id = AGENT_IDS[tier]
      const rules = expected[id]
      console.log(`\n== ${id} (host defaults + structural denies)`)
      for (const entry of TIER_DEFAULT_SAMPLES) {
        const server = evaluate(id, entry.action, [entry.resource])
        const unit = resolve(rules, entry.action, entry.resource)
        result(server === entry.expect && unit === entry.expect, `${entry.action} server=${server} expect=${entry.expect} unit=${unit} label=${entry.label}  ${entry.resource}`)
        if (server !== unit) divergences.push(`${id} ${entry.label}: live=${server} unit=${unit} :: ${entry.resource}`)
      }
    }

    // (e2) The job marker tool: allowed for the orchestrator, denied for every tier.
    console.log(`\n== tool ${TOOL_SAMPLES.action} ${TOOL_SAMPLES.resource}`)
    for (const id of AGENT_ORDER) {
      const rules = expected[id]
      const server = evaluate(id, TOOL_SAMPLES.action, [TOOL_SAMPLES.resource])
      sample(TOOL_SAMPLES.action, `${TOOL_SAMPLES.resource} (${id})`, server, resolve(rules, TOOL_SAMPLES.action, TOOL_SAMPLES.resource), TOOL_SAMPLES.expected[id])
    }

    // (e3) Any difference between the live effect and the unit resolver is listed, never hidden.
    console.log("\n== divergence: live vs unit resolver")
    if (divergences.length === 0) console.log("none")
    else for (const line of divergences) console.log(`DIVERGENCE ${line}`)

    // (f) No request may be left pending, for the session and for the location.
    const activeSession = sessionId
    const sessionPending: any[] = apiJson("get", `/api/session/${activeSession}/permission`)?.data ?? []
    const locationPending: any[] = apiJson("get", `/api/permission/request?${locationQuery(scratch)}`)?.data ?? []
    const leftover = [...new Map([...sessionPending, ...locationPending].map((request) => [request.id, request])).values()]
    result(leftover.length === 0, `no pending permission requests (${leftover.length})`)
    for (const request of leftover) console.log(`  pending ${request.id} ${request.action} ${JSON.stringify(request.resources)}`)

    apiJson("delete", `/api/session/${activeSession}`)
    sessionId = undefined

    console.log(`\n${failed === 0 ? "PASS" : "FAIL"}: ${failed === 0 ? `${total} checks` : `${failed} of ${total} checks`}`)
    return failed === 0 ? 0 : 1
  } finally {
    // Clean up even after a failed precondition or an unexpected API error.
    if (sessionId !== undefined) {
      try {
        const pending: any[] = apiJson("get", `/api/session/${sessionId}/permission`)?.data ?? []
        for (const request of pending) apiJson("post", `/api/session/${sessionId}/permission/${request.id}/reply`, { decision: "reject" })
      } catch {}
      try {
        apiJson("delete", `/api/session/${sessionId}`)
      } catch {
        run(["session", "delete", sessionId], { cwd: scratch, allowFailure: true })
      }
      sessionId = undefined
    }
    rmSync(scratch, { recursive: true, force: true })
  }
}

execute()
  .then((code) => {
    process.exitCode = code
  })
  .catch((error) => {
    console.log(`\nFAIL: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = error instanceof Precondition ? 2 : 1
  })
