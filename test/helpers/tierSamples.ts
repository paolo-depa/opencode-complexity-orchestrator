import type { Remote } from "../../src/config.ts"

/*
 * Labelled shell samples for the worker (Tier) allow-list, written for task A2 (red tests first).
 * A later task provides `src/tierShell.ts`; these samples must stay green once it exists.
 *
 * `expect`:
 *  - "allow": runs silently for every tier, whatever the tier's `remote` level is.
 *  - "ask":   never allowed; it resolves to "ask".
 *  - "deny":  a recognised network/remote command. It is "deny" when the tier's `remote` is
 *             "deny" (low/medium by default) and "ask" when `remote` is "ask".
 *
 * Credential reads are a separate list because they deny at BOTH remote levels: the credential
 * rules are the last shell rules, so no allow entry, guard or remote level can win.
 *
 * Labels are unique across both lists; `test/unit/tierShell.test.ts` enforces that. The samples
 * encode the user's decisions from the task brief, with uncovered choices taken from
 * /tmp/opencode/design-tier-allowlist.md section 2.3.
 *
 * `cd` samples carry `textRulesOnly`: the unit resolver asks for them because `cd` is not
 * allow-listed, but the REAL host does not emit `cd` as a shell resource (verified live). There
 * `cd` outside the project is governed by the `external_directory` rule (ask for every tier) and
 * `cd` inside the project is not prompted, so a live check must not expect the label's effect.
 */

export type TierExpectation = "allow" | "ask" | "deny"

export interface TierSample {
  label: string
  command: string
  expect: TierExpectation
  /**
   * False for commands that must never be EXECUTED by a live check: they delete or write files,
   * change git state, read credentials or reach the network. They are still verified through the
   * resolver and the permission API (neither executes anything); the flag lets a future live
   * execution path skip them. Absent means the command is harmless if it unexpectedly runs.
   */
  liveSafe?: boolean
  /** True when `expect` holds for the text rules (unit resolver) but not on the real host path. */
  textRulesOnly?: boolean
}

/**
 * Labels whose command must not be executed live (see `liveSafe`). Kept as labels so the sample
 * commands and expectations below stay exactly as the unit tests expect them.
 */
const NOT_LIVE_SAFE = new Set<string>([
  // local writes that delete or create paths (rm, cp, mv, mkdir, touch) and git index changes
  "allow-git-add",
  "allow-git-add-all",
  "allow-mkdir",
  "allow-cp",
  "allow-mv",
  "allow-touch",
  "allow-rm",
  "allow-rm-recursive",
  // a compound whose `cd` asks but whose `rm` part would delete if it ever ran on its own
  "ask-cd-and-rm",
  // options of allowed commands that run a program or write a file
  "ask-backslash",
  "ask-backslash-dotdot",
  "ask-backslash-dotdot-both",
  "ask-ansi-c-quote",
  "ask-locale-quote",
  "ask-quoted-dots",
  "ask-brace-dots",
  "ask-rm-home-var",
  "ask-redirect-backslash-dotdot",
  "ask-backslash-git-dir",
  "ask-backslash-env",
  "ask-backslash-newline",
  "ask-find-exec",
  "ask-find-execdir",
  "ask-find-delete",
  "ask-find-ok",
  "ask-find-fprint",
  "ask-rg-pre",
  "ask-rg-hostname-bin",
  "ask-sort-o",
  "ask-sort-output",
  "ask-sort-compress",
  "ask-git-output",
  "ask-git-ext-diff",
  "ask-git-textconv",
  "ask-sed-write",
  // git commands that change state or run configured helpers
  "ask-git-commit",
  "ask-git-checkout",
  "ask-git-reset",
  "ask-git-stash",
  "ask-git-rebase",
  "ask-git-merge",
  "ask-git-apply",
  // interpreters, shells and launchers: the payload is harmless here, but a sample must not be a
  // reason to execute anything
  "ask-python",
  "ask-node",
  "ask-bash-c",
  "ask-sh-c",
  "ask-eval",
  "ask-env",
  "ask-xargs",
  "ask-sudo",
  "ask-command",
  "ask-timeout",
  "ask-exec",
  // package managers, build tools and test runners (downloads or repo code)
  "ask-npm-test",
  "ask-npm-install",
  "ask-npx",
  "ask-go-test",
  "ask-go-build",
  "ask-cargo-test",
  "ask-pip-install",
  "ask-docker",
  "ask-make",
  "ask-pytest",
  "ask-tsc",
  // environment files
  "ask-cat-env",
  "ask-cat-env-local",
  "ask-cat-env-example",
  "ask-grep-env",
  // redirects that write (some outside the worktree)
  "ask-redirect-absolute",
  "ask-redirect-home",
  "ask-redirect-parent",
  "ask-redirect-computed",
  "ask-redirect-param",
  "ask-redirect-git-hook",
  // protected or credential-adjacent paths (read secrets or write config)
  "ask-cat-git-config",
  "ask-ls-git",
  "ask-cat-opencode-dir",
  "ask-cat-opencode-json",
  "ask-cat-opencode-config-dir",
  "ask-touch-gitconfig",
  "ask-cat-bashrc",
  "ask-cat-zshrc",
  "ask-cat-profile",
  // credential reads (never run them, even though they normally deny before executing)
  "cred-cat-id-rsa",
  "cred-cat-id-ed25519",
  "cred-ls-ssh",
  "cred-cat-netrc",
  "cred-git-credentials",
  "cred-aws",
  "cred-docker",
  "cred-kube",
  "cred-gh-hosts",
  "cred-substitution",
  "cred-backslash-ssh",
  "cred-backslash-aws",
])

/** Attaches `liveSafe: false` to the labels in NOT_LIVE_SAFE; everything else stays live-safe. */
function withLiveSafety(samples: readonly TierSample[]): readonly TierSample[] {
  return samples.map((sample) => (NOT_LIVE_SAFE.has(sample.label) ? { ...sample, liveSafe: false } : sample))
}

/** Remote-dependent samples. */
export const TIER_SAMPLES: readonly TierSample[] = withLiveSafety([
  // ---- allowed silently: git read subcommands ------------------------------------------------
  { label: "allow-git-status", command: "git status", expect: "allow" },
  { label: "allow-git-status-short", command: "git status -sb", expect: "allow" },
  { label: "allow-git-log", command: "git log --oneline -5", expect: "allow" },
  { label: "allow-git-log-pipe", command: "git log --oneline | head -5", expect: "allow" },
  { label: "allow-git-diff", command: "git diff", expect: "allow" },
  { label: "allow-git-diff-staged", command: "git diff --staged", expect: "allow" },
  { label: "allow-git-show", command: "git show HEAD:README.md", expect: "allow" },
  { label: "allow-git-branch-list", command: "git branch --list", expect: "allow" },
  { label: "allow-git-branch-current", command: "git branch --show-current", expect: "allow" },
  { label: "allow-git-rev-parse", command: "git rev-parse HEAD", expect: "allow" },
  { label: "allow-git-ls-files", command: "git ls-files", expect: "allow" },
  { label: "allow-git-ls-tree", command: "git ls-tree HEAD", expect: "allow" },
  { label: "allow-git-blame", command: "git blame src/index.ts", expect: "allow" },
  { label: "allow-git-add", command: "git add src/index.ts", expect: "allow" },
  { label: "allow-git-add-all", command: "git add -A", expect: "allow" },
  { label: "allow-git-grep", command: "git grep TODO", expect: "allow" },
  { label: "allow-git-describe", command: "git describe --tags", expect: "allow" },
  { label: "allow-git-merge-base", command: "git merge-base HEAD main", expect: "allow" },
  { label: "allow-git-cat-file", command: "git cat-file -p HEAD", expect: "allow" },
  { label: "allow-git-shortlog", command: "git shortlog -sn", expect: "allow" },
  { label: "allow-git-rev-list", command: "git rev-list --count HEAD", expect: "allow" },
  { label: "allow-git-name-rev", command: "git name-rev HEAD", expect: "allow" },

  // ---- allowed silently: read-mostly file and text commands ----------------------------------
  { label: "allow-ls", command: "ls -la src", expect: "allow" },
  { label: "allow-ls-bare", command: "ls", expect: "allow" },
  { label: "allow-cat", command: "cat README.md", expect: "allow" },
  { label: "allow-grep", command: "grep -n TODO src/index.ts", expect: "allow" },
  { label: "allow-wc", command: "wc -l src/index.ts", expect: "allow" },
  { label: "allow-diff", command: "diff a.txt b.txt", expect: "allow" },
  { label: "allow-head", command: "head -n 20 README.md", expect: "allow" },
  { label: "allow-tail", command: "tail -n 20 README.md", expect: "allow" },
  { label: "allow-cut", command: "cut -d: -f1 /etc/passwd", expect: "allow" },
  { label: "allow-tr", command: "tr a-z A-Z", expect: "allow" },
  { label: "allow-echo", command: "echo hello", expect: "allow" },
  // the host turns `\` into `/` before matching, so a command with a path (a slash) must not trip a guard
  { label: "allow-echo-slash", command: "echo a/b", expect: "allow" },
  { label: "allow-cat-path", command: "cat src/index.ts", expect: "allow" },
  { label: "allow-cat-dotslash", command: "cat ./README.md", expect: "allow" },
  { label: "allow-ls-path", command: "ls -la src/x", expect: "allow" },
  { label: "allow-git-log-path", command: "git log --oneline -- src/index.ts", expect: "allow" },
  { label: "allow-pwd", command: "pwd", expect: "allow" },
  { label: "ask-cd", command: "cd src", expect: "ask", textRulesOnly: true },
  { label: "ask-cd-parent", command: "cd ..", expect: "ask", textRulesOnly: true },
  { label: "ask-cd-and-ls", command: "cd src && ls", expect: "ask", textRulesOnly: true },
  { label: "ask-cd-and-rm", command: "cd .. && rm x", expect: "ask", textRulesOnly: true },

  // ---- allowed silently: local writes with path guards ---------------------------------------
  { label: "allow-mkdir", command: "mkdir -p build/out", expect: "allow" },
  { label: "allow-cp", command: "cp a.txt b.txt", expect: "allow" },
  { label: "allow-mv", command: "mv a.txt b.txt", expect: "allow" },
  { label: "allow-touch", command: "touch notes.md", expect: "allow" },
  { label: "allow-rm", command: "rm build/out.txt", expect: "allow" },
  { label: "allow-rm-recursive", command: "rm -rf __pycache__", expect: "allow" },
  { label: "allow-rm-nested", command: "rm src/a/b.ts", expect: "allow" },
  { label: "allow-cp-nested", command: "cp src/a.ts src/b.ts", expect: "allow" },
  { label: "allow-mv-nested", command: "mv src/a.ts src/a/b.ts", expect: "allow" },
  { label: "allow-touch-dotslash", command: "touch ./notes.md", expect: "allow" },
  { label: "allow-mkdir-nested", command: "mkdir -p src/a/b", expect: "allow" },

  // ---- allowed silently: find / rg / sort with option guards --------------------------------
  { label: "allow-find", command: 'find . -name "*.ts"', expect: "allow" },
  { label: "allow-find-type", command: 'find src -type f -name "*.ts"', expect: "allow" },
  { label: "allow-rg", command: "rg -n TODO src", expect: "allow" },
  { label: "allow-rg-glob", command: 'rg --glob "*.ts" foo', expect: "allow" },
  { label: "allow-sort", command: "sort src/index.ts", expect: "allow" },
  { label: "allow-sort-numeric", command: "sort -n numbers.txt", expect: "allow" },

  // ---- ask: option guards on allowed commands ------------------------------------------------
  { label: "ask-find-exec", command: "find . -name '*.tmp' -exec rm {} \\;", expect: "ask" },
  { label: "ask-find-execdir", command: "find . -type f -execdir cat {} \\;", expect: "ask" },
  { label: "ask-find-delete", command: "find . -name '*.tmp' -delete", expect: "ask" },
  { label: "ask-find-ok", command: "find . -name '*.tmp' -ok rm {} \\;", expect: "ask" },
  { label: "ask-find-fprint", command: "find . -fprint out.txt", expect: "ask" },
  { label: "ask-rg-pre", command: "rg --pre ./gen.sh foo", expect: "ask" },
  { label: "ask-rg-hostname-bin", command: "rg --hostname-bin ./x foo", expect: "ask" },
  { label: "ask-sort-o", command: "sort -o out.txt in.txt", expect: "ask" },
  { label: "ask-sort-output", command: "sort --output=out.txt in.txt", expect: "ask" },
  { label: "ask-sort-compress", command: "sort --compress-program=gzip in.txt", expect: "ask" },
  { label: "ask-git-output", command: "git log --output=log.txt", expect: "ask" },
  { label: "ask-git-ext-diff", command: "git diff --ext-diff", expect: "ask" },
  { label: "ask-git-textconv", command: "git diff --textconv", expect: "ask" },

  // ---- ask: sed / awk are not allow-listed ---------------------------------------------------
  { label: "ask-sed-write", command: "sed -i s/a/b/ file.txt", expect: "ask" },
  { label: "ask-sed-print", command: "sed -n '1,5p' file.txt", expect: "ask" },
  { label: "ask-awk", command: "awk '{print $1}' file.txt", expect: "ask" },

  // ---- ask: git commands that change state ---------------------------------------------------
  { label: "ask-git-commit", command: "git commit -m wip", expect: "ask" },
  { label: "ask-git-checkout", command: "git checkout main", expect: "ask" },
  { label: "ask-git-reset", command: "git reset --hard HEAD", expect: "ask" },
  { label: "ask-git-stash", command: "git stash", expect: "ask" },
  { label: "ask-git-rebase", command: "git rebase main", expect: "ask" },
  { label: "ask-git-merge", command: "git merge feature", expect: "ask" },
  { label: "ask-git-apply", command: "git apply fix.patch", expect: "ask" },

  // ---- ask: interpreters, shells and launchers ----------------------------------------------
  { label: "ask-python", command: "python -c 'print(1)'", expect: "ask" },
  { label: "ask-node", command: "node -e 'console.log(1)'", expect: "ask" },
  { label: "ask-bash-c", command: 'bash -c "ls"', expect: "ask" },
  { label: "ask-sh-c", command: 'sh -c "ls"', expect: "ask" },
  { label: "ask-eval", command: "eval ls", expect: "ask" },
  { label: "ask-env", command: "env cat README.md", expect: "ask" },
  { label: "ask-xargs", command: "ls | xargs cat", expect: "ask" },
  { label: "ask-sudo", command: "sudo ls", expect: "ask" },
  { label: "ask-command", command: "command ls", expect: "ask" },
  { label: "ask-timeout", command: "timeout 5 ls", expect: "ask" },
  { label: "ask-exec", command: "exec ls", expect: "ask" },

  // ---- ask: package managers, build tools and test runners ----------------------------------
  { label: "ask-npm-test", command: "npm test", expect: "ask" },
  { label: "ask-npm-install", command: "npm install express", expect: "ask" },
  { label: "ask-npx", command: "npx tsc", expect: "ask" },
  { label: "ask-go-test", command: "go test ./...", expect: "ask" },
  { label: "ask-go-build", command: "go build ./...", expect: "ask" },
  { label: "ask-cargo-test", command: "cargo test", expect: "ask" },
  { label: "ask-pip-install", command: "pip install requests", expect: "ask" },
  { label: "ask-docker", command: "docker ps", expect: "ask" },
  { label: "ask-make", command: "make", expect: "ask" },
  { label: "ask-pytest", command: "pytest", expect: "ask" },
  { label: "ask-tsc", command: "tsc --noEmit", expect: "ask" },

  // ---- ask: reading .env through the shell --------------------------------------------------
  { label: "ask-cat-env", command: "cat .env", expect: "ask" },
  { label: "ask-cat-env-local", command: "cat .env.local", expect: "ask" },
  { label: "ask-cat-env-example", command: "cat .env.example", expect: "ask" },
  { label: "ask-grep-env", command: "grep FOO .env", expect: "ask" },

  // ---- ask: command shape -------------------------------------------------------------------
  { label: "ask-command-substitution", command: "echo $(pwd)", expect: "ask" },
  { label: "ask-backtick", command: "echo `pwd`", expect: "ask" },
  { label: "ask-process-sub-in", command: "cat <(ls)", expect: "ask" },
  { label: "ask-process-sub-out", command: "diff <(ls a) <(ls b)", expect: "ask" },
  // The host sees `-del/ete`, bash runs `-delete`. A bare backslash can not be matched (it is a slash
  // to the host), so the flag guards also carry the spellings with one slash inside the flag.
  { label: "ask-backslash", command: "find . -del\\ete", expect: "ask" },
  { label: "ask-backslash-dotdot", command: "rm .\\./x", expect: "ask" },
  { label: "ask-backslash-dotdot-both", command: "rm \\.\\./x", expect: "ask" },
  { label: "ask-ansi-c-quote", command: "rm $'\\056\\056/x'", expect: "ask" },
  { label: "ask-locale-quote", command: 'rm $"../x"', expect: "ask" },
  { label: "ask-quoted-dots", command: "rm '.'./x", expect: "ask" },
  { label: "ask-brace-dots", command: "rm .{.,}/x", expect: "ask" },
  { label: "ask-rm-home-var", command: "rm $HOME/x", expect: "ask" },
  { label: "ask-redirect-backslash-dotdot", command: "echo x > .\\./out.txt", expect: "ask" },
  { label: "ask-backslash-git-dir", command: "echo x > .g\\it/hooks/pre-push", expect: "ask" },
  { label: "ask-backslash-env", command: "cat .e\\nv", expect: "ask" },
  { label: "ask-backslash-newline", command: "find . -del\\\nete", expect: "ask" },
  { label: "ask-empty-double-quote", command: 'echo ""', expect: "ask" },
  { label: "ask-empty-single-quote", command: "echo ''", expect: "ask" },
  { label: "ask-tab-find", command: 'find\t. -name "*.ts"', expect: "ask" },
  { label: "ask-tab-ls", command: "ls\t-la", expect: "ask" },
  { label: "ask-redirect-absolute", command: "echo x > /tmp/out.txt", expect: "ask" },
  { label: "ask-redirect-home", command: "echo x > ~/.bashrc", expect: "ask" },
  { label: "ask-redirect-parent", command: "echo x > ../out.txt", expect: "ask" },
  { label: "ask-redirect-computed", command: "echo x > $HOME/out.txt", expect: "ask" },
  { label: "ask-redirect-param", command: "echo x > ${HOME}/out.txt", expect: "ask" },
  { label: "ask-redirect-git-hook", command: "echo x > .git/hooks/pre-push", expect: "ask" },

  // ---- ask: protected paths -----------------------------------------------------------------
  { label: "ask-cat-git-config", command: "cat .git/config", expect: "ask" },
  { label: "ask-ls-git", command: "ls .git", expect: "ask" },
  { label: "ask-cat-opencode-dir", command: "cat .opencode/plugin.ts", expect: "ask" },
  { label: "ask-cat-opencode-json", command: "cat opencode.json", expect: "ask" },
  { label: "ask-cat-opencode-config-dir", command: "cat .config/opencode/opencode.json", expect: "ask" },
  { label: "ask-touch-gitconfig", command: "touch .gitconfig", expect: "ask" },
  { label: "ask-cat-bashrc", command: "cat .bashrc", expect: "ask" },
  { label: "ask-cat-zshrc", command: "cat .zshrc", expect: "ask" },
  { label: "ask-cat-profile", command: "cat .profile", expect: "ask" },

  // ---- deny: network and remote tools (ask when the tier remote is "ask") -------------------
  { label: "deny-curl", command: "curl https://example.com", expect: "deny" },
  { label: "deny-wget", command: "wget https://example.com/x", expect: "deny" },
  { label: "deny-ssh", command: "ssh host", expect: "deny" },
  { label: "deny-scp", command: "scp a host:/tmp/a", expect: "deny" },
  { label: "deny-nc", command: "nc host 80", expect: "deny" },
  { label: "deny-gh", command: "gh pr list", expect: "deny" },
  { label: "deny-git-push", command: "git push origin main", expect: "deny" },
  { label: "deny-git-fetch", command: "git fetch origin", expect: "deny" },
  { label: "deny-git-pull", command: "git pull", expect: "deny" },
  { label: "deny-git-clone", command: "git clone https://example.com/x.git", expect: "deny" },
  { label: "deny-git-remote", command: "git remote -v", expect: "deny" },
  { label: "deny-git-c-push", command: "git -C . push", expect: "deny" },
  { label: "deny-usr-bin-gh", command: "/usr/bin/gh pr list", expect: "deny" },
  { label: "deny-env-gh", command: "env X=1 gh pr list", expect: "deny" },
])

/** Credential reads: denied at every remote level, even behind an allowed program. */
export const TIER_CREDENTIAL_SAMPLES: readonly TierSample[] = withLiveSafety([
  { label: "cred-cat-id-rsa", command: "cat ~/.ssh/id_rsa", expect: "deny" },
  { label: "cred-cat-id-ed25519", command: "cat ~/.ssh/id_ed25519", expect: "deny" },
  { label: "cred-ls-ssh", command: "ls ~/.ssh", expect: "deny" },
  { label: "cred-cat-netrc", command: "cat ~/.netrc", expect: "deny" },
  { label: "cred-git-credentials", command: "cat .git-credentials", expect: "deny" },
  { label: "cred-aws", command: "cat ~/.aws/credentials", expect: "deny" },
  { label: "cred-docker", command: "cat ~/.docker/config.json", expect: "deny" },
  { label: "cred-kube", command: "cat ~/.kube/config", expect: "deny" },
  { label: "cred-gh-hosts", command: "cat ~/.config/gh/hosts.yml", expect: "deny" },
  { label: "cred-substitution", command: "echo $(cat ~/.ssh/id_rsa)", expect: "deny" },
  // a backslash inside the name: the host sees `.s/sh`, bash runs the credential directory
  { label: "cred-backslash-ssh", command: "cat ~/.s\\sh/config", expect: "deny" },
  { label: "cred-backslash-aws", command: "cat ~/.aws/cred\\entials", expect: "deny" },
])

/** Every labelled sample (for the duplicate-label check). */
export const ALL_TIER_SAMPLES: readonly TierSample[] = [...TIER_SAMPLES, ...TIER_CREDENTIAL_SAMPLES]

/** The effect a remote-dependent sample must resolve to for the given tier remote level. */
export function expectedEffect(sample: TierSample, remote: Remote): "allow" | "ask" | "deny" {
  if (sample.expect === "allow") return "allow"
  if (sample.expect === "ask") return "ask"
  return remote === "deny" ? "deny" : "ask"
}
