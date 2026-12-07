// Adapter from the host's `ctx.storage` (readonly JSON in, out) to the mutable `StoragePort` the pure
// metrics modules consume. The conversion is a structural copy: storage only ever holds plain JSON, so
// rebuilding arrays and objects is exact.
//
// Type-only imports on purpose: this file is under `src/`, where a repo test forbids any value import that
// is not a `node:` builtin or a relative path.

// Why: ADR 0006 (no runtime dependencies).
import type { Plugin } from "@opencode/plugin"
import type { StorageEntry, StoragePort, StoredValue } from "./metrics/types.ts"

/**
 * Converts a JSON value from the host storage (readonly arrays/objects) to the mutable `StoredValue` shape
 * the job store consumes. Anything that is not JSON is treated as "nothing" (null).
 */
function toStored(value: unknown): StoredValue {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value
  if (Array.isArray(value)) return value.map((item) => toStored(item))
  if (typeof value === "object") {
    const record: { [key: string]: StoredValue } = {}
    for (const [key, item] of Object.entries(value)) record[key] = toStored(item)
    return record
  }
  return null
}

/** Builds a `StoragePort` over the given storage domain, converting reads and entries to mutable JSON. */
export function portFromStorage(storage: Plugin.Context["storage"]): StoragePort {
  return {
    async get(key: string): Promise<StoredValue | undefined> {
      const value = await storage.get(key)
      return value === undefined ? undefined : toStored(value)
    },
    async set(key: string, value: StoredValue): Promise<void> {
      await storage.set(key, value)
    },
    async remove(key: string): Promise<void> {
      await storage.remove(key)
    },
    async scan(options: { readonly prefix: string; readonly after?: string; readonly limit?: number }): Promise<{
      readonly entries: readonly StorageEntry[]
      readonly next?: string
    }> {
      const page = await storage.scan(options)
      const entries: StorageEntry[] = page.entries.map((entry) => ({ key: entry.key, value: toStored(entry.value) }))
      return page.next === undefined ? { entries } : { entries, next: page.next }
    },
  }
}
