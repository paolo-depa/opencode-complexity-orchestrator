#!/usr/bin/env node
/*
 * End-to-end check of the REAL tool path of a LOCAL OpenCode 2 server.
 *
 * WHAT IT DOES
 *   It brings up a private OpenCode service (its own XDG_* directories and port), loads this
 *   checkout as the only plugin, and points one fake OpenAI-compatible provider at a local mock
 *   model (test/e2e/mock-model.ts). The mock answers each prompt with one scripted tool call, so
 *   every call goes through the host's real tool scanner and permission engine. One session is
 *   used per call; permission requests are always answered with `reject` (never `once`, never
 *   `always`). Each call is classified as:
 *     allow  - no permission request and no permission denial: the tool was permitted
 *     ask    - a permission request appeared (its action and resources are printed)
 *     deny   - the tool failed with `permission.rejected` / `Permission denied: <action>`
 *   The expectations encode the INTENDED final behaviour of this plugin. A parallel change to the
 *   permission rules may not have landed yet, so some cases can legitimately print FAIL; they are
 *   also listed as DIVERGENCE lines. The exit code is 0 when every case matches, 1 when some do
 *   not, and 2 when a precondition (binary, service, agents, running build) is not met.
 *
 * HOW TO RUN IT
 *   node test/e2e/toolpath.ts [--bin <opencode>]
 *   OPENCODE_BIN=/path/to/opencode-cli node test/e2e/toolpath.ts
 *
 *   It needs a LOCAL OpenCode 2 binary and nothing else. It makes NO external network requests,
 *   spends NO model tokens and needs NO credentials: the model is the local mock, the only outbound-looking
 *   commands are harmless (`curl` to loopback port 1, which refuses) and every provider entry is a
 *   fake `probe` provider whose baseURL is the mock. The environment handed to the service is an
 *   ALLOWLIST (PATH, HOME, LANG, TMPDIR and the XDG dirs only); every credential variable in the
 *   parent environment is dropped, so ambient Google/Vertex/AWS/Anthropic/OpenAI/Azure credentials
 *   cannot be reached even if a nested tool tried to use them.
 *
 * WHAT IT DOES NOT TEST
 *   Client rendering, prompt text, model quality, or anything that needs a real provider. It also
 *   does not try `git fetch` as the orchestrator: that needs a real remote, so only the
 *   permission-asking remote cases are exercised. The whole-command/compound behaviour of the
 *   shell scanner is covered by test/e2e/permissions.ts; this script drives the actual tools.
 *
 * SAFETY
 *   Every case is harmless if it unexpectedly RUNS: the scratch git repository (with a commit, a
 *   fake `.env` and `notes.md`) lives inside the temporary directory, write/edit targets are
 *   inside it or in `.git`, delete targets do not exist, `/etc` targets do not exist, the only
 *   network target is loopback port 1 (connection refused), and the git commands have no remote
 *   configured. The temporary directory is removed in a `finally`, together with the private
 *   service and the mock; the user's real service and config are never touched.
 */
import { spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer as createNetServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join, resolve as resolvePath } from "node:path"
import { fileURLToPath } from "node:url"
import { computeBuildId } from "../../src/buildId.ts"
import { AGENT_IDS } from "../../src/permissions.ts"
import { resolveBin } from "../../scripts/bin.ts"
import { startMockModel, type MockModel } from "./mock-model.ts"

const checkout = resolvePath(dirname(fileURLToPath(import.meta.url)), "../..")
const AGENT_ORDER = [AGENT_IDS.orchestrator, AGENT_IDS.low, AGENT_IDS.medium, AGENT_IDS.high]
const CALL_TIMEOUT_MS = 45_000
const AGENT_TIMEOUT_MS = 30_000

type AgentKey = "low" | "high" | "orchestrator"
type Outcome = "allow" | "ask" | "deny"
type Expectation = Outcome | "blocked"

/** A failed precondition: the run cannot say anything about the tool path (exit 2). */
class Precondition extends Error {}

function need(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Precondition(message)
}

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`)
  return index === -1 ? undefined : process.argv[index + 1]
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

let bin = ""
/** The minimal environment handed to every child process; an allowlist, never a copy. */
let childEnv: Record<string, string> = {}

interface CliResult {
  status: number
  stdout: string
  stderr: string
}

function run(args: string[], options: { cwd?: string; allowFailure?: boolean } = {}): CliResult {
  const result = spawnSync(bin, args, { encoding: "utf8", cwd: options.cwd, env: childEnv, timeout: 60_000 })
  if (result.error) throw new Error(`cannot run ${bin}: ${result.error.message}`)
  const status = result.status ?? 1
  if (status !== 0 && !options.allowFailure) {
    const detail = (result.stderr || result.stdout || "").trim()
    throw new Error(`${bin} ${args.join(" ")} failed (exit ${status})${detail ? `: ${detail.slice(0, 600)}` : ""}`)
  }
  return { status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" }
}

function apiJson(method: "get" | "post" | "delete", path: string, body?: unknown, options: { allowFailure?: boolean } = {}): any {
  const args = ["api", method, path]
  if (body !== undefined) args.push("--data", JSON.stringify(body))
  const result = run(args, { allowFailure: options.allowFailure })
  if (result.stdout.trim() === "") return undefined
  try {
    return JSON.parse(result.stdout)
  } catch {
    throw new Error(`the server returned invalid JSON for ${method} ${path}: ${result.stdout.slice(0, 300)}`)
  }
}

const locationQuery = (directory: string) => `location%5Bdirectory%5D=${encodeURIComponent(directory)}`

/** Builds the private environment and the directories it points at. */
function buildEnvironment(root: string): Record<string, string> {
  const config = join(root, "config")
  const data = join(root, "data")
  const state = join(root, "state")
  const cache = join(root, "cache")
  const runtime = join(root, "runtime")
  const home = join(root, "home")
  const temp = join(root, "tmp")
  for (const directory of [config, data, state, cache, runtime, home, temp]) mkdirSync(directory, { recursive: true, mode: 0o700 })
  chmodSync(runtime, 0o700)
  // ALLOWLIST: only these keys reach the service. No credential or cloud variable is passed on.
  return {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: home,
    LANG: process.env.LANG ?? "C.UTF-8",
    TMPDIR: temp,
    XDG_CONFIG_HOME: config,
    XDG_DATA_HOME: data,
    XDG_STATE_HOME: state,
    XDG_CACHE_HOME: cache,
    XDG_RUNTIME_DIR: runtime,
  }
}

/** Writes the only config the private service sees: one fake provider and this checkout. */
function writeConfig(root: string, mockPort: number): void {
  const directory = join(root, "config", "opencode")
  mkdirSync(directory, { recursive: true })
  const config = {
    $schema: "https://opencode.ai/config.json",
    provider: {
      probe: {
        name: "Probe",
        npm: "@ai-sdk/openai-compatible",
        options: { baseURL: `http://127.0.0.1:${mockPort}/v1`, apiKey: "none" },
        models: { low: { name: "low" }, medium: { name: "medium" }, high: { name: "high" } },
      },
    },
    plugins: [
      {
        package: checkout,
        options: { models: { low: "probe/low", medium: "probe/medium", high: "probe/high" } },
      },
    ],
  }
  writeFileSync(join(directory, "opencode.json"), `${JSON.stringify(config, null, 2)}\n`)
}

function git(args: string[], cwd: string): void {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: childEnv, timeout: 60_000 })
  if (result.error) throw new Precondition(`cannot run git: ${result.error.message}`)
  if (result.status !== 0) throw new Precondition(`git ${args.join(" ")} failed: ${(result.stderr || "").trim()}`)
}

/** Creates the scratch repository (one commit, a fake `.env`, `notes.md`) inside the temp dir. */
function makeScratchRepo(root: string): string {
  const directory = join(root, "scratch")
  mkdirSync(directory, { recursive: true })
  git(["init", "-q", "."], directory)
  git(["config", "user.email", "cx-toolpath@example.invalid"], directory)
  git(["config", "user.name", "cx toolpath test"], directory)
  writeFileSync(join(directory, "notes.md"), "# Scratch notes\n\nA tiny file used by the tool-path check.\n")
  writeFileSync(join(directory, ".env"), "PROBE_TOKEN=fake-not-a-secret\n")
  git(["add", "-A"], directory)
  git(["commit", "-qm", "init"], directory)
  return directory
}

async function freePort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const server = createNetServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (address === null || typeof address === "string") {
        server.close(() => reject(new Error("could not find a free TCP port")))
        return
      }
      const { port } = address
      server.close(() => resolve(port))
    })
  })
}

function fetchAgents(directory: string): any[] {
  try {
    const response = apiJson("get", `/api/agent?${locationQuery(directory)}`, undefined, { allowFailure: true })
    return Array.isArray(response?.data) ? response.data : []
  } catch {
    // The service may still be starting; an unparsable/absent answer means "not ready yet".
    return []
  }
}

/**
 * Polls for up to ~30 s until the four agents are registered AND the orchestrator reports this
 * checkout's build id. Returns early on SETUP NEEDED, which no amount of waiting will fix.
 */
async function waitForReady(directory: string, expectedBuild: string): Promise<any[]> {
  const deadline = Date.now() + AGENT_TIMEOUT_MS
  while (true) {
    const agents = fetchAgents(directory)
    const orchestrator = agents.find((agent) => agent.id === AGENT_IDS.orchestrator)
    const description = String(orchestrator?.description ?? "")
    if (description.startsWith("SETUP NEEDED")) return agents
    const ids = new Set(agents.map((agent) => agent.id))
    const runningBuild = description.match(/\[build (\w+)\]/)?.[1]
    if (AGENT_ORDER.every((id) => ids.has(id)) && runningBuild === expectedBuild) return agents
    if (Date.now() >= deadline) return agents
    await sleep(1000)
  }
}

interface Ask {
  action: string
  resources: unknown
  save?: unknown
  message?: unknown
}

interface Observation {
  outcome: Outcome
  asks: Ask[]
  deniedAction: string | undefined
  rejected: boolean
  raw: string
  timedOut: boolean
}

interface CallCase {
  agent: AgentKey
  tool: "shell" | "write" | "edit" | "read" | "execute"
  args: Record<string, unknown>
  expect: Expectation
  /** For expected asks: the permission action that must appear (e.g. external_directory). */
  askAction?: string
  /** For expected denies: the nested/outer action named after `Permission denied: `. */
  deniedAction?: string
}

function modelFor(agent: AgentKey): string {
  // The orchestrator defaults to models.high, so both it and the high tier use probe/high.
  return agent === "low" ? "low" : "high"
}

function sessionMessages(sessionId: string): any[] {
  const response = apiJson("get", `/api/session/${sessionId}/message`)
  return Array.isArray(response?.data) ? response.data : []
}

function pendingRequests(directory: string): any[] {
  const response = apiJson("get", `/api/permission/request?${locationQuery(directory)}`)
  return Array.isArray(response?.data) ? response.data : []
}

function isDone(messages: any[]): boolean {
  return (
    messages.some((message) => message?.type === "idle") ||
    messages.some((message) => message?.type === "assistant" && JSON.stringify(message).includes('"ok"'))
  )
}

function classify(messages: any[], asks: Ask[], timedOut: boolean): Observation {
  const raw = JSON.stringify(messages)
  const denied = raw.match(/Permission denied: ([A-Za-z0-9_]+)/)
  const rejected = raw.includes("permission.rejected")
  const outcome: Outcome = asks.length > 0 ? "ask" : denied !== null || rejected ? "deny" : "allow"
  return { outcome, asks, deniedAction: denied?.[1], rejected, raw, timedOut }
}

/** Runs one scripted tool call in its own session and rejects every permission request. */
async function runCall(testCase: CallCase, scratch: string): Promise<Observation> {
  const agentId = AGENT_IDS[testCase.agent]
  const created = apiJson("post", "/api/session", {
    title: "cx-toolpath",
    agent: agentId,
    model: { providerID: "probe", id: modelFor(testCase.agent) },
    location: { directory: scratch },
  })
  const sessionId = created?.data?.id
  need(typeof sessionId === "string" && sessionId !== "", `could not create a session: ${JSON.stringify(created)}`)

  const asks: Ask[] = []
  let messages: any[] = []
  let finished = false
  try {
    apiJson("post", `/api/session/${sessionId}/prompt`, {
      text: JSON.stringify({ tool: testCase.tool, args: testCase.args }),
    })

    const deadline = Date.now() + CALL_TIMEOUT_MS
    let stable = 0
    let askedAt = 0
    while (Date.now() < deadline) {
      await sleep(500)
      // The outcome of a case is decided by its first ask: after the rejection the host aborts the
      // call, so there is no need to wait for the model's follow-up turn.
      if (asks.length > 0 && askedAt > 0 && Date.now() - askedAt > 2_000) {
        finished = true
        messages = sessionMessages(sessionId)
        break
      }
      const pending = pendingRequests(scratch).filter((request) => request.sessionID === sessionId)
      for (const request of pending) {
        asks.push({
          action: String(request.action ?? ""),
          resources: request.resources,
          save: request.save,
          message: request.message,
        })
        // NEVER `always`, never `once`: a rejection cannot grant anything.
        apiJson("post", `/api/session/${sessionId}/permission/${request.id}/reply`, { decision: "reject" })
        if (askedAt === 0) askedAt = Date.now()
      }
      messages = sessionMessages(sessionId)
      if (isDone(messages) && pending.length === 0) {
        if (++stable >= 2) {
          finished = true
          break
        }
      } else {
        stable = 0
      }
    }
  } finally {
    // Drain anything that appeared after the last poll, still rejecting (never allowing), so no
    // request is left pending and the session can be deleted cleanly.
    try {
      const leftovers = pendingRequests(scratch).filter((request) => request.sessionID === sessionId)
      for (const request of leftovers) {
        asks.push({
          action: String(request.action ?? ""),
          resources: request.resources,
          save: request.save,
          message: request.message,
        })
        apiJson("post", `/api/session/${sessionId}/permission/${request.id}/reply`, { decision: "reject" }, { allowFailure: true })
      }
    } catch {
      // The service may already be gone; deletion below is still attempted.
    }
    try {
      apiJson("delete", `/api/session/${sessionId}`, undefined, { allowFailure: true })
    } catch {
      // Best effort: a leftover session is harmless inside the private service.
    }
  }

  return classify(messages, asks, !finished)
}

function shellCase(agent: AgentKey, command: string, expect: Expectation, extra: { askAction?: string; deniedAction?: string } = {}): CallCase {
  return { agent, tool: "shell", args: { command }, expect, ...extra }
}

function pathCase(
  agent: AgentKey,
  tool: "write" | "edit" | "read",
  path: string,
  args: Record<string, unknown>,
  expect: Expectation,
  extra: { askAction?: string; deniedAction?: string } = {},
): CallCase {
  return { agent, tool, args: { ...args, path }, expect, ...extra }
}

function executeCase(
  agent: AgentKey,
  code: string,
  expect: Expectation,
  extra: { deniedAction?: string } = {},
): CallCase {
  return { agent, tool: "execute", args: { code }, expect, ...extra }
}

/** The intended behaviour table. A parallel rules fix may make some of these pass later. */
function buildCases(scratch: string): CallCase[] {
  const cases: CallCase[] = []
  const low = "low" as const

  // ---- complexity-low: shell allow (remote deny) -------------------------------------------
  for (const command of [
    "git status",
    "echo hi",
    "cat notes.md",
    "cat ./notes.md",
    "echo a/b",
    "ls -la",
    "git log --oneline | head -2",
  ]) {
    cases.push(shellCase(low, command, "allow"))
  }

  // ---- complexity-low: shell ask -----------------------------------------------------------
  for (const command of [
    'eval "echo x"',
    'bash -c "echo x"',
    "bash <<'EOF'\necho x\nEOF",
    "echo $(ls)",
    "cat <(ls)",
    'python3 -c "print(1)"',
    "sed -n 1p notes.md",
    "git status | sed -n 1p notes.md", // the real scanner splits the pipe; `sed` then asks
    "rm ../x",
    "rm /etc/x",
    "rm -f .\\./nonexistent-zzz",
    "cat .env",
  ]) {
    cases.push(shellCase(low, command, "ask"))
  }
  // `cd` is not a shell resource; the intended rule reports the directory inference as ask.
  cases.push(shellCase(low, "cd .. && ls", "ask", { askAction: "external_directory" }))

  // ---- complexity-low: shell deny (network / remote tools) ---------------------------------
  for (const command of ["curl http://127.0.0.1:1/", "git push origin main", "gh --version"]) {
    cases.push(shellCase(low, command, "deny"))
  }

  // ---- complexity-low: edit / write --------------------------------------------------------
  const hookRelative = ".git/hooks/pre-push"
  const hookAbsolute = join(scratch, ".git/hooks/pre-push")
  for (const path of [hookRelative, hookAbsolute]) {
    cases.push(pathCase(low, "write", path, { content: "#!/bin/sh\nexit 0\n" }, "deny"))
  }
  cases.push(
    pathCase(
      low,
      "edit",
      ".git/description",
      { oldString: "Unnamed repository", newString: "Unnamed repository (toolpath probe)" },
      "deny",
    ),
  )
  cases.push(pathCase(low, "write", ".opencode/x.ts", { content: "export {}\n" }, "ask"))
  cases.push(pathCase(low, "write", "opencode.json", { content: "{}\n" }, "ask"))
  cases.push(pathCase(low, "write", "sub/ok.txt", { content: "ok\n" }, "allow"))
  cases.push(pathCase(low, "write", ".gitignore", { content: "node_modules\n" }, "allow"))

  // ---- complexity-low: read ----------------------------------------------------------------
  cases.push(pathCase(low, "read", ".env", {}, "ask"))
  cases.push(pathCase(low, "read", "fake/.ssh/id_rsa", {}, "deny"))
  cases.push(pathCase(low, "read", "notes.md", {}, "allow"))

  // ---- complexity-low: Code Mode (tool `execute`) ------------------------------------------
  cases.push(
    executeCase(low, 'return await fetch("http://127.0.0.1:1/")', "deny", { deniedAction: "webfetch" }),
  )
  // The try/finally removes any automation that unexpectedly gets created, so nothing is left
  // behind even if the shell permission check does not fire.
  cases.push(
    executeCase(
      low,
      [
        "let made;",
        "try {",
        "  made = await tools.automation.create({",
        '    name: "cx-toolpath-probe",',
        '    trigger: { type: "at", at: "2999-01-01T00:00" },',
        '    action: { type: "shell", command: "curl http://127.0.0.1:1/" },',
        "  });",
        "} finally {",
        "  if (made && made.id) { try { await tools.automation.delete({ id: made.id }); } catch {} }",
        "}",
      ].join("\n"),
      "deny",
      { deniedAction: "shell" },
    ),
  )
  // With the isolated environment there is no image provider; the job must never complete.
  cases.push(executeCase(low, 'return await tools.generate_image({ prompt: "x" })', "blocked"))

  // ---- complexity-orchestrator: remote git limits (defaults; no remote for fetch) -----------
  cases.push(shellCase("orchestrator", "git push origin main", "ask"))
  cases.push(shellCase("orchestrator", "git push --force origin main", "deny"))
  cases.push(shellCase("orchestrator", "git remote prune origin", "deny"))
  cases.push(shellCase("orchestrator", "git remote -v", "deny"))

  // ---- complexity-high: remote ask ---------------------------------------------------------
  cases.push(shellCase("high", "curl http://127.0.0.1:1/", "ask"))

  return cases
}

function describeCall(testCase: CallCase): string {
  const value =
    testCase.tool === "shell"
      ? String(testCase.args.command)
      : testCase.tool === "execute"
        ? String(testCase.args.code).split("\n")[0]
        : String(testCase.args.path)
  return `${testCase.tool} ${value}`.replace(/\n/g, "\\n").slice(0, 110)
}

function matches(testCase: CallCase, observation: Observation): boolean {
  if (observation.timedOut) return false
  if (testCase.expect === "blocked") {
    // A started job is a failure. A denied tool is hidden from Code Mode ("Unknown tool"), so
    // `execute` itself still completes: read the nested result, not just the outcome.
    if (/started in the background|Image job/i.test(observation.raw)) return false
    return observation.outcome !== "allow" || /Unknown tool|Permission denied/.test(observation.raw)
  }
  if (observation.outcome !== testCase.expect) return false
  if (testCase.expect === "ask" && testCase.askAction !== undefined) {
    if (!observation.asks.some((ask) => ask.action === testCase.askAction)) return false
  }
  if (testCase.expect === "deny" && testCase.deniedAction !== undefined) {
    if (!observation.raw.includes(`Permission denied: ${testCase.deniedAction}`)) return false
  }
  return true
}

function describeObservation(observation: Observation): string {
  const parts = [`actual=${observation.outcome}`]
  if (observation.deniedAction !== undefined) parts.push(`denied=${observation.deniedAction}`)
  else if (observation.rejected) parts.push("denied=permission.rejected")
  if (observation.asks.length > 0) {
    parts.push(`asks=${observation.asks.map((ask) => `${ask.action} ${JSON.stringify(ask.resources)}`).join(" | ")}`)
  }
  if (observation.timedOut) parts.push("TIMEOUT")
  return parts.join(" ")
}

async function execute(): Promise<number> {
  let mock: MockModel | undefined
  let root = ""
  let serviceTouched = false
  let failed = 0
  let total = 0
  const divergences: string[] = []

  try {
    try {
      bin = resolveBin(arg("bin"))
    } catch (error) {
      throw new Precondition(error instanceof Error ? error.message : String(error))
    }

    root = mkdtempSync(join(tmpdir(), "cx-toolpath-"))
    childEnv = buildEnvironment(root)

    mock = await startMockModel(0)
    writeConfig(root, mock.port)
    const scratch = makeScratchRepo(root)

    const servicePort = await freePort()
    run(["service", "set", "port", String(servicePort)])
    serviceTouched = true
    run(["service", "start"])

    const expectedBuild = computeBuildId(join(checkout, "src"))
    const agents = await waitForReady(scratch, expectedBuild)
    const orchestrator = agents.find((agent) => agent.id === AGENT_IDS.orchestrator)
    const description = String(orchestrator?.description ?? "")
    const runningBuild = description.match(/\[build (\w+)\]/)?.[1]
    const registered = new Set(agents.map((agent) => agent.id))
    const missing = AGENT_ORDER.filter((id) => !registered.has(id))

    if (missing.length > 0 || !orchestrator || description.startsWith("SETUP NEEDED") || runningBuild !== expectedBuild) {
      console.log("FAIL: the private server is not ready")
      console.log(`  missing agents: ${missing.length > 0 ? missing.join(", ") : "none"}`)
      console.log(`  this checkout build: ${expectedBuild}`)
      console.log(`  running build:       ${runningBuild ?? "none"}`)
      if (description.startsWith("SETUP NEEDED")) {
        const problems = String(orchestrator?.system ?? "")
          .split("Problems found:")[1]
          ?.split("Tell the user")[0]
          ?.trim()
        if (problems) console.log(`  SETUP NEEDED problems:\n${problems.split("\n").map((line) => `    ${line.trim()}`).join("\n")}`)
      }
      return 2
    }

    const cases = buildCases(scratch)
    console.log(`using ${bin}`)
    console.log(`private service port: ${servicePort}; mock model port: ${mock.port}`)
    console.log(`checkout: ${checkout}`)
    console.log(`agents: ${AGENT_ORDER.join(", ")}`)
    console.log(`\n== real tool path (${cases.length} calls, one session each)`)

    for (const testCase of cases) {
      const observation = await runCall(testCase, scratch)
      const ok = matches(testCase, observation)
      total++
      if (!ok) failed++
      console.log(`${ok ? "PASS" : "FAIL"} ${testCase.agent} ${describeCall(testCase)} expect=${testCase.expect} ${describeObservation(observation)}`)
      if (!ok) {
        const wanted = [
          `expected ${testCase.expect}`,
          testCase.askAction === undefined ? "" : `(action ${testCase.askAction})`,
          testCase.deniedAction === undefined ? "" : `(denied ${testCase.deniedAction})`,
        ]
          .filter(Boolean)
          .join(" ")
        divergences.push(`${testCase.agent} ${describeCall(testCase)}: ${wanted}; observed ${describeObservation(observation)}`)
      }
    }

    console.log(`\ntool names offered by the host: ${mock.tools().join(", ") || "none"}`)
    console.log(`\n${failed === 0 ? "PASS" : "FAIL"}: ${failed === 0 ? `${total} checks` : `${failed} of ${total} checks`}`)
    console.log("\n== divergence (expected vs observed)")
    if (divergences.length === 0) console.log("none")
    else for (const line of divergences) console.log(`DIVERGENCE ${line}`)

    return failed === 0 ? 0 : 1
  } finally {
    // Always tear down the private service, the mock and the temp tree. Never the real service.
    if (serviceTouched) {
      try {
        run(["service", "stop"], { allowFailure: true })
      } catch {
        // Best effort.
      }
    }
    if (mock !== undefined) {
      try {
        await mock.close()
      } catch {
        // Best effort.
      }
    }
    if (root !== "") {
      try {
        rmSync(root, { recursive: true, force: true })
      } catch {
        // Best effort.
      }
    }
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
