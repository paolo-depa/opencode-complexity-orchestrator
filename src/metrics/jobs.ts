// Job markers: the only thing the plugin persists about a job. A job is what the user hands to the
// orchestrator, from its first plan until the plan is exhausted. Markers carry no tokens and no money.
//
// Storage layout: one entry per job, key `job:<sessionID>:<number zero-padded to 6 digits>`, value a
// plain JSON object `{ job, label?, sessionID, start, end?, status, children }`. Entries are written
// field by field and validated field by field on the way back in; anything malformed is ignored.
//
// All mutating calls for one session are serialized through a per-session promise chain, so concurrent
// calls never lose an update or allocate the same job number twice. Different sessions run concurrently.

import type {
  ChildRef,
  Clock,
  JobMarker,
  JobStatus,
  SessionSource,
  StorageEntry,
  StoragePort,
  StoredValue,
} from "./types.ts"

/** The public job-marker store. */
export interface Jobs {
  start(sessionID: string, label?: string): Promise<JobMarker>
  end(sessionID: string): Promise<JobMarker | undefined>
  ensureOpen(sessionID: string): Promise<JobMarker>
  attach(sessionID: string, childID: string): Promise<JobMarker>
  list(sessionID: string): Promise<readonly JobMarker[]>
  get(sessionID: string, job: number): Promise<JobMarker | undefined>
  latest(sessionID: string): Promise<JobMarker | undefined>
  prune(source: Pick<SessionSource, "exists">): Promise<number>
}

const JOB_PREFIX = "job:"
const SCAN_PAGE_LIMIT = 100

type StoredMarker = { readonly key: string; readonly marker: JobMarker }

// ---- Keys and JSON shape ------------------------------------------------------------------------------------

function jobKey(sessionID: string, job: number): string {
  return `${JOB_PREFIX}${sessionID}:${String(job).padStart(6, "0")}`
}

function sessionPrefix(sessionID: string): string {
  return `${JOB_PREFIX}${sessionID}:`
}

function serializeMarker(marker: JobMarker): StoredValue {
  const value: { [key: string]: StoredValue } = {}
  value.job = marker.job
  if (marker.label !== undefined) value.label = marker.label
  value.sessionID = marker.sessionID
  value.start = marker.start
  if (marker.end !== undefined) value.end = marker.end
  value.status = marker.status
  value.children = [...marker.children]
  return value
}

function isJobStatus(value: StoredValue): value is JobStatus {
  return value === "open" || value === "closed" || value === "abandoned"
}

/** Validates every field of a stored value. Returns undefined when any field is missing or mistyped. */
function parseMarker(value: StoredValue | undefined): JobMarker | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined
  const record = value as { [key: string]: StoredValue }

  const job = record.job
  if (typeof job !== "number" || !Number.isInteger(job) || job < 1) return undefined

  const sessionID = record.sessionID
  if (typeof sessionID !== "string") return undefined

  const start = record.start
  if (typeof start !== "number" || !Number.isFinite(start)) return undefined

  const status = record.status
  if (!isJobStatus(status)) return undefined

  const rawChildren = record.children
  if (!Array.isArray(rawChildren)) return undefined
  const children: string[] = []
  for (const child of rawChildren) {
    if (typeof child !== "string") return undefined
    children.push(child)
  }

  const label = record.label
  if (label !== undefined && typeof label !== "string") return undefined

  const end = record.end
  if (end !== undefined && (typeof end !== "number" || !Number.isFinite(end))) return undefined

  return {
    job,
    ...(label !== undefined ? { label } : {}),
    sessionID,
    start,
    ...(end !== undefined ? { end } : {}),
    status,
    children,
  }
}

// ---- Storage reads ------------------------------------------------------------------------------------------

/** Reads every entry under `prefix`, following `next` cursors. */
async function scanAll(port: StoragePort, prefix: string): Promise<readonly StorageEntry[]> {
  const entries: StorageEntry[] = []
  let after: string | undefined
  for (;;) {
    const page = await port.scan(after === undefined ? { prefix, limit: SCAN_PAGE_LIMIT } : { prefix, after, limit: SCAN_PAGE_LIMIT })
    entries.push(...page.entries)
    if (page.next === undefined || page.next === after) return entries
    after = page.next
  }
}

/** All valid markers of one session, sorted by job number ascending. */
async function readSession(port: StoragePort, sessionID: string): Promise<StoredMarker[]> {
  const entries = await scanAll(port, sessionPrefix(sessionID))
  const markers: StoredMarker[] = []
  for (const entry of entries) {
    const marker = parseMarker(entry.value)
    if (marker === undefined || marker.sessionID !== sessionID) continue
    markers.push({ key: entry.key, marker })
  }
  markers.sort((a, b) => a.marker.job - b.marker.job)
  return markers
}

function nextJobNumber(markers: readonly StoredMarker[]): number {
  let highest = 0
  for (const { marker } of markers) if (marker.job > highest) highest = marker.job
  return highest + 1
}

/** The highest-numbered open marker, if any (normally at most one exists). */
function latestOpen(markers: readonly StoredMarker[]): StoredMarker | undefined {
  let open: StoredMarker | undefined
  for (const candidate of markers) {
    if (candidate.marker.status !== "open") continue
    if (open === undefined || candidate.marker.job > open.marker.job) open = candidate
  }
  return open
}

// ---- Unlocked operations (call only from inside the per-session chain) --------------------------------------

async function startUnlocked(port: StoragePort, clock: Clock, sessionID: string, label?: string): Promise<JobMarker> {
  const markers = await readSession(port, sessionID)
  const now = clock.now()

  for (const { key, marker } of markers) {
    if (marker.status !== "open") continue
    const abandoned: JobMarker = { ...marker, end: now, status: "abandoned" }
    await port.set(key, serializeMarker(abandoned))
  }

  const job = nextJobNumber(markers)
  const trimmed = label?.trim()
  const marker: JobMarker = {
    job,
    ...(trimmed !== undefined && trimmed.length > 0 ? { label: trimmed } : {}),
    sessionID,
    start: now,
    status: "open",
    children: [],
  }
  await port.set(jobKey(sessionID, job), serializeMarker(marker))
  return marker
}

async function endUnlocked(port: StoragePort, clock: Clock, sessionID: string): Promise<JobMarker | undefined> {
  const markers = await readSession(port, sessionID)
  const open = latestOpen(markers)
  if (open === undefined) return undefined
  const closed: JobMarker = { ...open.marker, end: clock.now(), status: "closed" }
  await port.set(open.key, serializeMarker(closed))
  return closed
}

/** Returns the open marker (creating an unlabelled one when none is open), together with its key. */
async function openOrCreate(port: StoragePort, clock: Clock, sessionID: string): Promise<StoredMarker> {
  const markers = await readSession(port, sessionID)
  const open = latestOpen(markers)
  if (open !== undefined) return open

  const job = nextJobNumber(markers)
  const marker: JobMarker = { job, sessionID, start: clock.now(), status: "open", children: [] }
  const key = jobKey(sessionID, job)
  await port.set(key, serializeMarker(marker))
  return { key, marker }
}

async function attachUnlocked(port: StoragePort, clock: Clock, sessionID: string, childID: string): Promise<JobMarker> {
  const opened = await openOrCreate(port, clock, sessionID)
  if (opened.marker.children.includes(childID)) return opened.marker
  const updated: JobMarker = { ...opened.marker, children: [...opened.marker.children, childID] }
  await port.set(opened.key, serializeMarker(updated))
  return updated
}

async function listUnlocked(port: StoragePort, sessionID: string): Promise<readonly JobMarker[]> {
  const markers = await readSession(port, sessionID)
  return markers.map(({ marker }) => marker)
}

async function getUnlocked(port: StoragePort, sessionID: string, job: number): Promise<JobMarker | undefined> {
  const marker = parseMarker(await port.get(jobKey(sessionID, job)))
  if (marker === undefined) return undefined
  if (marker.sessionID !== sessionID || marker.job !== job) return undefined
  return marker
}

async function latestUnlocked(port: StoragePort, sessionID: string): Promise<JobMarker | undefined> {
  const markers = await readSession(port, sessionID)
  return markers.length === 0 ? undefined : markers[markers.length - 1].marker
}

async function pruneUnlocked(port: StoragePort, source: Pick<SessionSource, "exists">): Promise<number> {
  const entries = await scanAll(port, JOB_PREFIX)
  const bySession = new Map<string, StoredMarker[]>()
  for (const entry of entries) {
    const marker = parseMarker(entry.value)
    if (marker === undefined) continue
    const group = bySession.get(marker.sessionID)
    if (group === undefined) bySession.set(marker.sessionID, [{ key: entry.key, marker }])
    else group.push({ key: entry.key, marker })
  }

  let removed = 0
  for (const [sessionID, markers] of bySession) {
    if (await source.exists(sessionID)) continue
    for (const { key } of markers) {
      await port.remove(key)
      removed += 1
    }
  }
  return removed
}

// ---- Public factory -----------------------------------------------------------------------------------------

/**
 * Creates the job-marker store. Every operation of one session runs after the previous one has settled
 * (a per-session promise chain); operations of different sessions are independent.
 */
export function createJobs(port: StoragePort, clock: Clock): Jobs {
  const queues = new Map<string, Promise<unknown>>()

  function enqueue<T>(sessionID: string, task: () => Promise<T>): Promise<T> {
    const previous = queues.get(sessionID) ?? Promise.resolve()
    const result = previous.then(task, task)
    const settled: Promise<void> = result.then(
      () => undefined,
      () => undefined,
    )
    queues.set(sessionID, settled)
    void settled.then(() => {
      if (queues.get(sessionID) === settled) queues.delete(sessionID)
    })
    return result
  }

  return {
    start: (sessionID, label) => enqueue(sessionID, () => startUnlocked(port, clock, sessionID, label)),
    end: (sessionID) => enqueue(sessionID, () => endUnlocked(port, clock, sessionID)),
    ensureOpen: (sessionID) => enqueue(sessionID, async () => (await openOrCreate(port, clock, sessionID)).marker),
    attach: (sessionID, childID) => enqueue(sessionID, () => attachUnlocked(port, clock, sessionID, childID)),
    list: (sessionID) => enqueue(sessionID, () => listUnlocked(port, sessionID)),
    get: (sessionID, job) => enqueue(sessionID, () => getUnlocked(port, sessionID, job)),
    latest: (sessionID) => enqueue(sessionID, () => latestUnlocked(port, sessionID)),
    prune: (source) => pruneUnlocked(port, source),
  }
}

// ---- Reconciliation -----------------------------------------------------------------------------------------

/**
 * Ids of refs that are not already attached to `m` and whose `created` lies in `[m.start, upper)`, where
 * `upper = m.end ?? nextStart ?? Infinity`. Sorted by created ascending, then id. Used to attribute children
 * whose creation events were missed: a closed job ends at `m.end`, an open one ends where the next job starts
 * (`nextStart`) or, absent a next job, never.
 */
export function reconcile(m: JobMarker, nextStart: number | undefined, refs: readonly ChildRef[]): readonly string[] {
  const upper = m.end ?? nextStart ?? Infinity
  const attached = new Set(m.children)
  const selected: ChildRef[] = []
  for (const ref of refs) {
    if (attached.has(ref.id)) continue
    if (ref.created < m.start) continue
    if (ref.created >= upper) continue
    selected.push(ref)
  }
  selected.sort((a, b) => {
    if (a.created !== b.created) return a.created - b.created
    if (a.id < b.id) return -1
    if (a.id > b.id) return 1
    return 0
  })
  return selected.map((ref) => ref.id)
}
