import { existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"

export const PACKAGE_NAME = "opencode-complexity-orchestrator"

/** Agent ids this plugin registers. Stray copies are files named `<id>.md`. */
export const AGENT_IDS = ["complexity-orchestrator", "complexity-low", "complexity-medium", "complexity-high"] as const

const PLUGIN_FILE_NAMES = [PACKAGE_NAME, `${PACKAGE_NAME}.ts`, `${PACKAGE_NAME}.js`, `${PACKAGE_NAME}.mjs`, `${PACKAGE_NAME}.cjs`]

/** Exact names this plugin creates in the `agents`, `commands` and `plugins` folders. */
export function pluginArtifactNames(): string[] {
  return [...AGENT_IDS.map((id) => `${id}.md`), ...PLUGIN_FILE_NAMES]
}

export function isPluginArtifactName(name: string): boolean {
  return pluginArtifactNames().includes(name)
}

export type Entry = string | { package: string; options?: Record<string, unknown> }

/** Removes // and block comments and trailing commas without touching string contents. */
export function stripJsonc(text: string): string {
  let out = ""
  let inString = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    const next = text[i + 1]
    if (inString) {
      out += ch
      if (ch === "\\") out += text[++i] ?? ""
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
    } else if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++
      out += "\n"
    } else if (ch === "/" && next === "*") {
      i += 2
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++
      i++
    } else {
      out += ch
    }
  }
  return out.replace(/,(\s*[}\]])/g, "$1")
}

export function hasComments(text: string): boolean {
  return stripJsonc(text).replace(/\s+/g, "") !== text.replace(/,(\s*[}\]])/g, "$1").replace(/\s+/g, "")
}

export function parseConfig(text: string): Record<string, any> {
  const parsed = JSON.parse(stripJsonc(text))
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("config root is not an object")
  return parsed
}

export function entryPackage(entry: Entry): string {
  return typeof entry === "string" ? entry : String(entry.package)
}

export function isOurs(entry: Entry, checkout?: string): boolean {
  const pkg = entryPackage(entry)
  if (checkout && stripTrailingSlash(pkg) === stripTrailingSlash(checkout)) return true
  return packageNameOf(pkg) === PACKAGE_NAME
}

/** The package part of a spec, without a version, git ref, protocol or directory prefix. */
function packageNameOf(spec: string): string {
  let value = stripTrailingSlash(spec.trim())
  const hash = value.indexOf("#")
  if (hash !== -1) value = value.slice(0, hash)
  const query = value.indexOf("?")
  if (query !== -1) value = value.slice(0, query)
  value = value.replace(/^git\+/, "")
  const scheme = value.indexOf("://")
  if (scheme !== -1) value = value.slice(scheme + 3)
  value = value.replace(/^(?:github|gitlab|bitbucket|npm|file):/, "")
  const segments = value.split("/").filter(Boolean)
  if (segments.length === 0) return ""
  let name = segments[segments.length - 1].replace(/\.git$/, "")
  const at = name.lastIndexOf("@")
  if (at > 0) name = name.slice(0, at)
  const scope = segments[segments.length - 2]
  if (scope && scope.startsWith("@")) return `${scope}/${name}`
  return name
}

function stripTrailingSlash(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, "") : path
}

/**
 * Every file or directory directly inside the plugin folders whose name is exactly one this
 * plugin creates. Similar user files (for example `code-complexity-reviewer.md`) are not touched.
 */
export function leftoverPaths(configHome: string, directory: string): string[] {
  const roots = ["agents", "commands", "plugins"].flatMap((folder) => [join(configHome, folder), join(directory, ".opencode", folder)])
  return roots.flatMap((root) =>
    existsSync(root) ? readdirSync(root).filter((name) => isPluginArtifactName(name)).map((name) => join(root, name)) : [],
  )
}

/** Removes `paths` only when `confirm` approves them, and returns the paths it removed. */
export function removeIfConfirmed(paths: string[], confirm: (paths: string[]) => boolean): string[] {
  if (paths.length === 0 || !confirm(paths)) return []
  for (const path of paths) rmSync(path, { recursive: true, force: true })
  return paths
}

/** Writes via a temp file in the same directory and renames, keeping the previous content as `<path>.bak`. */
export function writeFileAtomic(path: string, content: string): void {
  const temp = join(dirname(path), `.${basename(path)}.${process.pid}.${Date.now()}.tmp`)
  if (existsSync(path)) writeFileSync(`${path}.bak`, readFileSync(path))
  try {
    writeFileSync(temp, content)
    renameSync(temp, path)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}

export function isLocalSpec(spec: string): boolean {
  return spec.startsWith("/") || spec.startsWith("./") || spec.startsWith("../") || spec.startsWith("file:") || spec.startsWith("~")
}

export interface Normalized {
  config: Record<string, any>
  found: number
  options: Record<string, unknown> | undefined
}

/**
 * Leaves exactly one entry for this plugin, pointing at `spec`, and keeps the options of the
 * first entry that had any, or `savedOptions` when none is left (`opencode plugin remove` deletes
 * the whole entry, options included). Other plugins and every other key are left untouched.
 */
export function normalizeEntries(config: Record<string, any>, spec: string, checkout?: string, savedOptions?: Record<string, unknown>): Normalized {
  const plugins: Entry[] = Array.isArray(config.plugins) ? config.plugins : []
  const ours = plugins.filter((entry) => isOurs(entry, checkout))
  const withOptions = ours.find((entry) => typeof entry !== "string" && entry.options && Object.keys(entry.options).length > 0)
  const found = withOptions && typeof withOptions !== "string" ? withOptions.options : undefined
  const options = found ?? (savedOptions && Object.keys(savedOptions).length > 0 ? savedOptions : undefined)
  const replacement: Entry = options ? { package: spec, options } : spec
  const firstIndex = plugins.findIndex((entry) => isOurs(entry, checkout))
  const rest = plugins.filter((entry) => !isOurs(entry, checkout))
  const merged = [...rest]
  merged.splice(firstIndex === -1 ? merged.length : Math.min(firstIndex, merged.length), 0, replacement)
  return { config: { ...config, plugins: merged }, found: ours.length, options }
}

export function modelKey(model: { providerID: string; id: string; variant?: string } | undefined): string {
  if (!model) return "-"
  return `${model.providerID}/${model.id}${model.variant ? `#${model.variant}` : ""}`
}

/** Major version from `opencode --version` output such as "opencode v2.4.2" or "1.18.2". */
export function majorVersion(output: string): number | undefined {
  const match = output.match(/(\d+)\.\d+(?:\.\d+)?/)
  return match ? Number(match[1]) : undefined
}

/** The `src` directory of the installed copy of this package under a cache directory, ignoring dependencies' own src folders. */
export function findInstalledSrc(root: string, depth = 5): string | undefined {
  if (!existsSync(root) || depth < 0) return undefined
  for (const name of readdirSync(root)) {
    const path = join(root, name)
    if (!statSync(path).isDirectory()) continue
    if (name === PACKAGE_NAME && root.endsWith("node_modules") && existsSync(join(path, "src"))) return join(path, "src")
    if (name === "node_modules" || !root.endsWith("node_modules")) {
      const inner = findInstalledSrc(path, depth - 1)
      if (inner) return inner
    }
  }
  return undefined
}
