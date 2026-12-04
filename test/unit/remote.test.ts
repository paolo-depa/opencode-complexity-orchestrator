import { test } from "node:test"
import assert from "node:assert/strict"
import type { OrchestratorRemote } from "../../src/config.ts"
import { orchestratorPermissions } from "../../src/permissions.ts"
import { credentialReadRules, credentialShellRules, orchestratorShellRules } from "../../src/remote.ts"
import { resolve, resolveCommand, resolveWhole, subCommands } from "../helpers/resolve.ts"
import {
  ALLOW,
  ASK,
  CREDENTIALS,
  DEFAULT_ALLOWANCE,
  DESTRUCTIVE,
  EDIT_SAMPLES,
  FETCH_LOCAL_DAMAGE,
  GH_READ_SAMPLES,
  GH_WRITE_SAMPLES,
  GIT_READ_SAMPLES,
  GIT_WRITE_SAMPLES,
  NOT_ALLOWLISTED,
  OPTION_EXECUTION,
  READ_SAMPLES,
  SHELL_SAMPLES,
} from "../helpers/samples.ts"

function allowance(extra: Partial<OrchestratorRemote> = {}): OrchestratorRemote {
  return { ...DEFAULT_ALLOWANCE, extraCommands: [], ...extra }
}

function effectOf(remote: OrchestratorRemote, command: string) {
  return resolveCommand(orchestratorShellRules(remote), command)
}

test("default allowance: read-class commands are allowed", () => {
  for (const command of ALLOW) assert.equal(effectOf(DEFAULT_ALLOWANCE, command), "allow", command)
})

test("default allowance: write-class commands ask", () => {
  for (const command of ASK) assert.equal(effectOf(DEFAULT_ALLOWANCE, command), "ask", command)
})

test("default allowance: destructive commands are denied", () => {
  for (const command of DESTRUCTIVE) assert.equal(effectOf(DEFAULT_ALLOWANCE, command), "deny", command)
})

test("default allowance: fetches that can overwrite or delete local refs or history are denied", () => {
  for (const command of FETCH_LOCAL_DAMAGE) assert.equal(effectOf(DEFAULT_ALLOWANCE, command), "deny", command)
})

test("default allowance: option-execution commands are denied", () => {
  for (const command of OPTION_EXECUTION) assert.equal(effectOf(DEFAULT_ALLOWANCE, command), "deny", command)
})

test("default allowance: credential commands are denied", () => {
  for (const command of CREDENTIALS) assert.equal(effectOf(DEFAULT_ALLOWANCE, command), "deny", command)
})

test("default allowance: anything not allowlisted is denied, compound commands included", () => {
  for (const command of NOT_ALLOWLISTED) assert.equal(effectOf(DEFAULT_ALLOWANCE, command), "deny", command)
})

test("a compound command asks when one part asks and none denies", () => {
  assert.equal(effectOf(DEFAULT_ALLOWANCE, "git fetch origin && git push origin main"), "ask")
  assert.equal(effectOf(DEFAULT_ALLOWANCE, "gh pr list; gh pr create --title t"), "ask")
})

test("git:false removes the git commands and leaves gh alone", () => {
  const remote = allowance({ git: false })
  for (const command of [...GIT_READ_SAMPLES, ...GIT_WRITE_SAMPLES]) assert.equal(effectOf(remote, command), "deny", command)
  for (const command of GH_READ_SAMPLES) assert.equal(effectOf(remote, command), "allow", command)
  for (const command of GH_WRITE_SAMPLES) assert.equal(effectOf(remote, command), "ask", command)
})

test("github:false removes the gh commands (including gh api) and leaves git alone", () => {
  const remote = allowance({ github: false })
  for (const command of [...GH_READ_SAMPLES, ...GH_WRITE_SAMPLES]) assert.equal(effectOf(remote, command), "deny", command)
  for (const command of GIT_READ_SAMPLES) assert.equal(effectOf(remote, command), "allow", command)
  for (const command of GIT_WRITE_SAMPLES) assert.equal(effectOf(remote, command), "ask", command)
})

test("git:false and github:false leave only denies", () => {
  const rules = orchestratorShellRules(allowance({ git: false, github: false }))
  assert.ok(rules.every((rule) => rule.effect === "deny"))
  for (const command of [...GIT_READ_SAMPLES, ...GIT_WRITE_SAMPLES, ...GH_READ_SAMPLES, ...GH_WRITE_SAMPLES]) assert.equal(resolveCommand(rules, command), "deny", command)
})

test("read:ask and read:deny change only the read class", () => {
  for (const read of ["ask", "deny"] as const) {
    const remote = allowance({ read })
    for (const command of [...GIT_READ_SAMPLES, ...GH_READ_SAMPLES]) assert.equal(effectOf(remote, command), read, command)
    for (const command of [...GIT_WRITE_SAMPLES, ...GH_WRITE_SAMPLES]) assert.equal(effectOf(remote, command), "ask", command)
  }
})

test("write:deny turns every write-class command into deny, gh api and extraCommands included", () => {
  const remote = allowance({ write: "deny", extraCommands: ["glab mr list *"] })
  for (const command of [...GIT_WRITE_SAMPLES, ...GH_WRITE_SAMPLES, "glab mr list --all", "git push --tags"]) assert.equal(effectOf(remote, command), "deny", command)
  for (const command of [...GIT_READ_SAMPLES, ...GH_READ_SAMPLES]) assert.equal(effectOf(remote, command), "allow", command)
})

test("extraCommands resolve to the write effect, never allow", () => {
  const extra = ["glab mr list *", "glab mr view *"]
  const asking = allowance({ extraCommands: extra })
  assert.equal(effectOf(asking, "glab mr list --all"), "ask")
  assert.equal(effectOf(asking, "glab mr list"), "ask")
  assert.equal(effectOf(asking, "glab mr view 3"), "ask")
  assert.equal(effectOf(asking, "glab mr merge 3"), "deny")
  assert.equal(effectOf(asking, "glab mr list > x"), "deny")
  assert.equal(effectOf(allowance({ read: "allow", extraCommands: extra }), "glab mr list --all"), "ask")
  assert.equal(effectOf(allowance({ write: "deny", extraCommands: extra }), "glab mr list --all"), "deny")
  assert.equal(effectOf(allowance({ git: false, github: false, extraCommands: extra }), "glab mr list --all"), "ask")
})

const EXTRA_SETS: string[][] = [[], ["glab mr list *"], ["git *", "gh *"]]

test("invariants hold for every combination of git, github, read, write and extraCommands", () => {
  const cases: OrchestratorRemote[] = []
  for (const git of [true, false])
    for (const github of [true, false])
      for (const read of ["allow", "ask", "deny"] as const)
        for (const write of ["ask", "deny"] as const)
          for (const extraCommands of EXTRA_SETS) cases.push({ git, github, read, write, extraCommands })
  assert.equal(cases.length, 4 * 3 * 2 * 3)

  const alwaysDeny = [...DESTRUCTIVE, ...FETCH_LOCAL_DAMAGE, ...OPTION_EXECUTION, ...CREDENTIALS]
  const writeSamples = [...GIT_WRITE_SAMPLES, ...GH_WRITE_SAMPLES, "glab mr list --all"]

  for (const remote of cases) {
    const label = JSON.stringify(remote)
    const rules = orchestratorShellRules(remote)

    // (i) destructive, option-execution and credential samples are denied whatever the options
    for (const command of alwaysDeny) assert.equal(resolveCommand(rules, command), "deny", `${label}: ${command}`)

    // (ii) a write-class command never resolves to allow
    for (const command of writeSamples) assert.notEqual(resolveCommand(rules, command), "allow", `${label}: ${command}`)

    // (iii) the broad rule: unknown commands are denied (unless the user opened them via extraCommands)
    if (!remote.extraCommands.some((entry) => entry.startsWith("git") || entry.startsWith("gh"))) {
      for (const command of NOT_ALLOWLISTED) assert.equal(resolveCommand(rules, command), "deny", `${label}: ${command}`)
    }
    for (const command of ["ls", "rm -rf x", "curl https://example.com", "some-unknown-tool --flag"]) {
      assert.equal(resolveCommand(rules, command), "deny", `${label}: ${command}`)
    }

    // (iv) shape: only shell rules, broad deny first, credential denies last
    assert.ok(rules.every((rule) => rule.action === "shell"), label)
    assert.deepEqual(rules[0], { action: "shell", resource: "*", effect: "deny" }, label)
    const credentials = credentialShellRules()
    assert.deepEqual(rules.slice(-credentials.length), credentials, label)
    // the only other effect is the "ask" of the read-class guards, emitted only while read is "allow"
    assert.ok(rules.every((rule) => rule.effect === "deny" || rule.effect === remote.read || rule.effect === remote.write || (rule.effect === "ask" && remote.read === "allow")), label)
    assert.ok(rules.every((rule) => rule.effect !== "allow" || rule.effect === remote.read), label)
    assert.ok(!rules.some((rule) => rule.effect === "allow" && rule.resource.startsWith("gh api")), label)
  }
})

/** Allowed read-class commands that are a single command (no compound operators). */
const READ_ALLOWED = ALLOW.filter((command) => !/[;|&]/.test(command))

/** `word` -> `w"ord"`: a quote pair that splits the word. */
function quoteWord(word: string): string {
  return word.length < 2 ? word : word.slice(0, 1) + '"' + word.slice(1) + '"'
}

/** Variants of an allowed command that hide a flag or word from a text pattern. */
function disguises(command: string): string[] {
  const [first, ...rest] = command.split(" ")
  return [
    // a quote inside a flag, around a value, or splitting the command name
    `${command} --fl"a"g`,
    `${command} --fl'a'g`,
    `${command} "--x"`,
    `${command} '--x'`,
    `${command} ""`,
    [first, ...rest.map(quoteWord)].join(" "),
    // a tab as separator
    `${command}\t--x`,
    `${command} --a\t--b`,
    command.replace(/ /g, "\t"),
    // brace expansion
    `${command} --{a,b}`,
    `${command} {--x,}`,
    // a backslash
    `${command} --f\\oo`,
    `${command} \\\n--x`,
    // command and parameter substitution, backtick, process substitution
    `${command} $(id)`,
    `${command} "$(id)"`,
    `${command} $HOME`,
    `${command} \${IFS}--x`,
    `${command} \`id\``,
    `${command} <(id)`,
    // newline and carriage return
    `${command}\n--x`,
    `${command}\r--x`,
  ]
}

test("mutations: a disguised read-class command never resolves to allow (splitting and whole-text resolvers)", () => {
  assert.ok(READ_ALLOWED.length >= 20)
  for (const command of READ_ALLOWED) {
    assert.equal(effectOf(DEFAULT_ALLOWANCE, command), "allow", command)
    assert.equal(resolveWhole(orchestratorShellRules(DEFAULT_ALLOWANCE), command), "allow", command)
    for (const variant of disguises(command)) {
      assert.notEqual(resolveCommand(orchestratorShellRules(DEFAULT_ALLOWANCE), variant), "allow", JSON.stringify(variant))
      assert.notEqual(resolveWhole(orchestratorShellRules(DEFAULT_ALLOWANCE), variant), "allow", JSON.stringify(variant))
    }
  }
})

test("mutations: disguised dangerous git fetch/ls-remote options never allow, with extraCommands too", () => {
  const dangerous = [
    "git fetch . --upload-pack=x",
    "git fetch origin --upload-pack=x",
    "git ls-remote origin --upload-pack=x",
    "git fetch origin +refs/heads/*:refs/heads/*",
    "git fetch origin -f",
    "git fetch origin --prune-tags",
    "git fetch origin --depth=1",
    "git fetch origin main:main",
  ]
  for (const extraCommands of [[], ["git *"]]) {
    const rules = orchestratorShellRules(allowance({ extraCommands }))
    for (const command of dangerous) {
      for (const variant of [command, ...disguises(command)]) {
        assert.notEqual(resolveCommand(rules, variant), "allow", JSON.stringify(variant))
        assert.notEqual(resolveWhole(rules, variant), "allow", JSON.stringify(variant))
      }
    }
  }
  // the quoted, tab and brace spellings of the F-01 exploits resolve to ask or deny, never allow
  for (const command of [
    'git fetch . "--upload-pack=sh -c id"',
    "git ls-remote origin\t--upload-pack=cmd",
    "git fetch . {--upload-pack=cmd,}",
    'git fetch origin "+refs/heads/*:refs/heads/*"',
    "git fetch origin\t-f",
  ]) {
    for (const effect of [resolveCommand(orchestratorShellRules(DEFAULT_ALLOWANCE), command), resolveWhole(orchestratorShellRules(DEFAULT_ALLOWANCE), command)]) {
      assert.ok(effect === "ask" || effect === "deny", `${JSON.stringify(command)}: ${effect}`)
    }
  }
})

test("read-class guards: a guarded command asks under read:allow and follows read:ask / read:deny otherwise", () => {
  const guarded = ['git fetch origin "x"', "git fetch origin\t--x", "git ls-remote https://example.com/x.git", "git fetch .", 'gh search issues "foo"', "gh pr list --state {open,closed}"]
  assert.equal(effectOf(allowance({ read: "allow" }), guarded[0]), "ask")
  for (const command of guarded) {
    assert.equal(effectOf(allowance({ read: "ask" }), command), "ask", command)
    // the guard must never raise a denied read class to ask
    assert.equal(effectOf(allowance({ read: "deny" }), command), "deny", command)
    assert.equal(resolveWhole(orchestratorShellRules(allowance({ read: "deny" })), command), "deny", command)
  }
  // the guards are scoped to the read commands: they add no ask to anything else
  const rules = orchestratorShellRules(DEFAULT_ALLOWANCE)
  assert.equal(resolveCommand(rules, 'ls "x"'), "deny")
  assert.equal(resolveCommand(rules, "git status\t"), "deny")
  assert.equal(resolveCommand(rules, 'git push --force "x"'), "deny")
  assert.equal(resolveCommand(rules, 'gh api repos/o/r -X "DELETE"'), "deny")
})

test("read-class guards: plain fetch and ls-remote forms stay allowed", () => {
  for (const command of ["git fetch", "git fetch origin", "git fetch origin main", "git fetch --prune origin", "git fetch --all --prune", "git ls-remote origin"]) {
    assert.equal(effectOf(DEFAULT_ALLOWANCE, command), "allow", command)
    assert.equal(resolveWhole(orchestratorShellRules(DEFAULT_ALLOWANCE), command), "allow", command)
  }
})

test("read-class guards: URL and path targets of fetch and ls-remote ask, with and without extra flags", () => {
  for (const target of ["https://x/y.git", "ssh://git@x/y", "git@x:y.git", "user@host", "file:///tmp/r", ".", "..", "./r", "../r", "/tmp/r", "~/r"]) {
    for (const command of [`git ls-remote ${target}`, `git ls-remote --heads ${target}`, `git ls-remote origin ${target}`]) {
      assert.notEqual(effectOf(DEFAULT_ALLOWANCE, command), "allow", command)
      assert.notEqual(resolveWhole(orchestratorShellRules(DEFAULT_ALLOWANCE), command), "allow", command)
    }
    for (const command of [`git fetch ${target}`, `git fetch --prune ${target}`, `git fetch origin ${target}`]) {
      assert.notEqual(effectOf(DEFAULT_ALLOWANCE, command), "allow", command)
      assert.notEqual(resolveWhole(orchestratorShellRules(DEFAULT_ALLOWANCE), command), "allow", command)
    }
  }
})

test("S2b: the fetch denies hold under every allowance, git:false and read:deny included", () => {
  for (const git of [true, false])
    for (const read of ["allow", "ask", "deny"] as const)
      for (const command of FETCH_LOCAL_DAMAGE) {
        const rules = orchestratorShellRules(allowance({ git, read }))
        assert.equal(resolveCommand(rules, command), "deny", `${git}/${read}: ${command}`)
        assert.equal(resolveWhole(rules, command), "deny", `${git}/${read}: ${command}`)
      }
})

test("the denies still win when extraCommands opens git and gh wholesale", () => {
  const remote = allowance({ extraCommands: ["git *", "gh *"] })
  assert.equal(effectOf(remote, "git status"), "ask")
  assert.equal(effectOf(remote, "git -C x config remote.origin.url"), "deny")
  assert.equal(effectOf(remote, "git push --force"), "deny")
  assert.equal(effectOf(remote, "gh auth token"), "deny")
  assert.equal(effectOf(remote, "gh repo delete o/r"), "deny")
})

test("credentialShellRules denies any command that mentions a credential file", () => {
  const rules = credentialShellRules()
  assert.ok(rules.every((rule) => rule.action === "shell" && rule.effect === "deny"))
  for (const command of [
    "cat ~/.ssh/id_rsa",
    "cat ~/.ssh",
    "less /home/u/.git-credentials",
    "cat ~/.netrc",
    "cat ~/.config/gh/hosts.yml",
    "cat ~/.aws/credentials",
    "gh pr create --body-file ~/.ssh/id_rsa",
    "echo $(cat ~/.ssh/id_rsa)",
    "scp x:/y ./id_ed25519",
  ]) {
    assert.equal(resolveCommand(rules, command), "deny", command)
  }
  for (const command of ["ls", "git status", "cat README.md", "npm test"]) assert.equal(resolveCommand(rules, command), "ask", command)
})

test("credentialReadRules denies the credential files and nothing in the project", () => {
  const rules = credentialReadRules()
  assert.ok(rules.every((rule) => rule.action === "read" && rule.effect === "deny"))
  for (const path of [...READ_SAMPLES.deny, "/root/.ssh/known_hosts"]) assert.equal(resolve(rules, "read", path), "deny", path)
  for (const path of READ_SAMPLES.allow) assert.notEqual(resolve(rules, "read", path), "deny", path)
})

test("samples: labels are disjoint and read/edit samples resolve as labelled", () => {
  const seen = new Map<string, string>()
  for (const [label, commands] of [
    ["allow", SHELL_SAMPLES.allow],
    ["ask", SHELL_SAMPLES.ask],
    ["deny", SHELL_SAMPLES.deny],
  ] as const) {
    for (const command of commands) {
      const previous = seen.get(command)
      assert.equal(previous, undefined, `${command} is labelled both ${previous} and ${label}`)
      seen.set(command, label)
    }
  }

  const rules = orchestratorPermissions(DEFAULT_ALLOWANCE)
  for (const path of READ_SAMPLES.allow) assert.equal(resolve(rules, "read", path), "allow", path)
  for (const path of READ_SAMPLES.deny) assert.equal(resolve(rules, "read", path), "deny", path)
  for (const path of EDIT_SAMPLES.deny) assert.equal(resolve(rules, "edit", path), "deny", path)
})

test("resolver: wildcards, ?, trailing ' *', last match wins, no match asks", () => {
  const rule = (resource: string, effect: "allow" | "ask" | "deny", action = "shell") => ({ action, resource, effect })
  // * matches zero or more characters including /
  assert.equal(resolve([rule("git *", "allow")], "shell", "git push origin a/b"), "allow")
  assert.equal(resolve([rule("a*b", "allow")], "shell", "ab"), "allow")
  assert.equal(resolve([rule("a*b", "allow")], "shell", "a/x/b"), "allow")
  // the whole value must match
  assert.equal(resolve([rule("git", "allow")], "shell", "git push"), "ask")
  assert.equal(resolve([rule("*.env", "deny", "read")], "read", "/p/.env.example"), "ask")
  // ? matches exactly one character
  assert.equal(resolve([rule("a?c", "allow")], "shell", "abc"), "allow")
  assert.equal(resolve([rule("a?c", "allow")], "shell", "ac"), "ask")
  assert.equal(resolve([rule("a?c", "allow")], "shell", "abbc"), "ask")
  // everything else is literal and case-sensitive
  assert.equal(resolve([rule("a.c+(x)", "allow")], "shell", "a.c+(x)"), "allow")
  assert.equal(resolve([rule("a.c", "allow")], "shell", "abc"), "ask")
  assert.equal(resolve([rule("git fetch", "allow")], "shell", "GIT FETCH"), "ask")
  // a trailing " *" also matches the bare command, for shell only
  const status = [rule("git status *", "allow")]
  assert.equal(resolve(status, "shell", "git status"), "allow")
  assert.equal(resolve(status, "shell", "git status -s"), "allow")
  assert.equal(resolve(status, "shell", "git statusx"), "ask")
  assert.equal(resolve([rule("cat *", "allow", "read")], "read", "cat"), "ask")
  // last match wins
  assert.equal(resolve([rule("*", "deny"), rule("git *", "allow")], "shell", "git x"), "allow")
  assert.equal(resolve([rule("*", "allow"), rule("git *", "deny")], "shell", "git x"), "deny")
  assert.equal(resolve([rule("*", "allow"), rule("git *", "deny"), rule("git fetch *", "ask")], "shell", "git fetch o"), "ask")
  // actions are matched too, `*` included
  assert.equal(resolve([rule("*", "allow", "*")], "webfetch", "x"), "allow")
  assert.equal(resolve([rule("*", "deny", "edit")], "shell", "x"), "ask")
  // no rules, no match: ask
  assert.equal(resolve([], "shell", "ls"), "ask")
})

test("resolver: compound commands combine deny over ask over allow", () => {
  const rules = [
    { action: "shell", resource: "*", effect: "deny" as const },
    { action: "shell", resource: "ls *", effect: "allow" as const },
    { action: "shell", resource: "git push *", effect: "ask" as const },
  ]
  assert.equal(resolveCommand(rules, "ls"), "allow")
  assert.equal(resolveCommand(rules, "ls -l && ls /tmp"), "allow")
  assert.equal(resolveCommand(rules, "ls && git push"), "ask")
  assert.equal(resolveCommand(rules, "ls || rm x"), "deny")
  assert.equal(resolveCommand(rules, "git push; rm x"), "deny")
  assert.equal(resolveCommand(rules, "ls | wc"), "deny")
  assert.equal(resolveCommand(rules, "ls\nrm x"), "deny")
  assert.equal(resolveCommand(rules, "ls $(rm x)"), "deny")
  assert.equal(resolveCommand(rules, "ls `rm x`"), "deny")
  assert.equal(resolveCommand(rules, "ls $(ls $(rm x))"), "deny")
  assert.equal(resolveCommand(rules, "ls & rm x"), "deny")
  assert.equal(resolveCommand(rules, "ls 2>&1"), "allow")
})

test("resolver: sub-command extraction respects quotes", () => {
  assert.deepEqual(subCommands("a && b || c; d | e"), ["a", "b", "c", "d", "e"])
  assert.deepEqual(subCommands("echo 'a; b' \"c | d\""), ["echo 'a; b' \"c | d\""])
  assert.deepEqual(subCommands("echo $(cat x)"), ["cat x", "echo $(cat x)"])
  assert.deepEqual(subCommands("echo `cat x`"), ["cat x", "echo `cat x`"])
  assert.deepEqual(subCommands("echo \"$(cat x)\""), ["cat x", "echo \"$(cat x)\""])
  assert.deepEqual(subCommands("echo '$(cat x)'"), ["echo '$(cat x)'"])
})

test("resolver: backslashes are slashes in the pattern and the resource, as on the host", () => {
  const rule = (resource: string, effect: "allow" | "ask" | "deny") => ({ action: "shell", resource, effect })
  assert.equal(resolve([rule("echo a/b", "allow")], "shell", "echo a\\b"), "allow")
  assert.equal(resolve([rule("echo a\\b", "allow")], "shell", "echo a/b"), "allow")
  assert.equal(resolve([rule("*\\*", "allow")], "shell", "git ls-remote origin refs/heads/main"), "allow")
  assert.equal(resolveWhole([rule("git fetch *", "allow")], "git fetch origin feature\\x"), "allow")
})

// ---- backslash is a slash on the host (live findings 2026-12-03) ------------------------------

test("orchestrator: a slash in a ref or branch name is not an obfuscation (host normalizes `\\` to `/`)", () => {
  for (const command of ["git fetch origin feature/x", "git ls-remote origin refs/heads/main", "git ls-remote --heads origin refs/heads/feature/x"]) {
    assert.equal(effectOf(DEFAULT_ALLOWANCE, command), "allow", command)
    assert.equal(resolveWhole(orchestratorShellRules(DEFAULT_ALLOWANCE), command), "allow", command)
  }
  for (const command of ["git push origin feature/x", "git push -u origin feature/x"]) {
    assert.equal(effectOf(DEFAULT_ALLOWANCE, command), "ask", command)
  }
  assert.ok(!orchestratorShellRules(DEFAULT_ALLOWANCE).some((r) => /(^|\*)\\+(\*|$)/.test(r.resource)), "no rule that is only a backslash")
})

test("orchestrator mutations: one backslash inside a read-class flag never allows (the host sees a slash inside the flag)", () => {
  // flags of each command that a deny or the read class must stop (ls-remote has no --depth etc.)
  const shared = ["--upload-pack=x", "--receive-pack=x", "--exec=x", "--config", "-c"]
  const flagsOf: Record<string, string[]> = {
    "git fetch": [...shared, "--prune-tags", "--depth=1", "--shallow-since=x", "--force", "-f", "-P"],
    "git ls-remote": [...shared, "--get-url"],
  }
  const spellings = (flag: string) => Array.from({ length: flag.length - 1 }, (_, i) => flag.slice(0, i + 1) + "\\" + flag.slice(i + 1))
  for (const extraCommands of [[], ["git *"]]) {
    const rules = orchestratorShellRules(allowance({ extraCommands }))
    for (const [prefix, flags] of Object.entries(flagsOf)) {
      for (const flag of flags) {
        for (const spelling of spellings(flag)) {
          for (const command of [`${prefix} origin ${spelling}`, `${prefix} ${spelling} origin`]) {
            assert.notEqual(resolveCommand(rules, command), "allow", JSON.stringify(command))
            assert.notEqual(resolveWhole(rules, command), "allow", JSON.stringify(command))
          }
        }
      }
    }
  }
})

test("orchestrator mutations: one backslash inside a credential name still denies", () => {
  const names = [".git-credentials", ".netrc", ".aws/credentials", ".ssh", ".gnupg", ".docker/config.json", ".kube/config", ".oscrc", "id_rsa", "id_ed25519", "gh/hosts.yml", "glab-cli", ".config/git/credentials"]
  const rules = orchestratorShellRules(DEFAULT_ALLOWANCE)
  for (const name of names) {
    for (let i = 1; i < name.length; i++) {
      const spelling = name.slice(0, i) + "\\" + name.slice(i)
      for (const command of [`git fetch origin ${spelling}`, `gh pr create --body-file ~/${spelling}`, `cat ${spelling}`]) {
        assert.equal(resolveCommand(rules, command), "deny", JSON.stringify(command))
        assert.equal(resolveWhole(rules, command), "deny", JSON.stringify(command))
      }
    }
  }
})

test("git remote prune prints the remote URL with embedded credentials: denied under every allowance", () => {
  for (const git of [true, false])
    for (const read of ["allow", "ask", "deny"] as const)
      for (const write of ["ask", "deny"] as const)
        for (const extraCommands of [[], ["git *"], ["git remote *"]]) {
          const rules = orchestratorShellRules(allowance({ git, read, write, extraCommands }))
          for (const command of ["git remote prune origin", "git remote prune --dry-run origin", "git remote prune", "git remote -v prune origin"]) {
            assert.equal(resolveCommand(rules, command), "deny", `${git}/${read}/${write}/${extraCommands}: ${command}`)
            assert.equal(resolveWhole(rules, command), "deny", `${git}/${read}/${write}/${extraCommands}: ${command}`)
          }
        }
  // the replacement the user can run: fetch --prune stays allowed and redacts the URL
  assert.equal(effectOf(DEFAULT_ALLOWANCE, "git fetch --prune origin"), "allow")
  // other remote subcommands keep their class
  assert.equal(effectOf(DEFAULT_ALLOWANCE, "git remote add up https://example.com/x.git"), "ask")
})
