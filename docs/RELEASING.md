# Releasing

A release is a git tag plus an npm publish. The tag is what triggers everything; see
[ADR 0004](adr/0004-ship-sources-release-by-tag.md) for why there is no build step.

## How a release works

Pushing a tag that matches `v*` runs `.github/workflows/release.yml`. The workflow sets
`permissions: {}` at the top, so every job has to grant what it needs explicitly. Jobs run in
order, each needing the one before it.

| Job | Needs | Permissions | What it does |
| --- | --- | --- | --- |
| `verify` | — | `contents: read` | Checks out without persisted credentials, sets up Node 24 with the npm cache, runs the tag/version/changelog guard, then `npm ci`, `npm run typecheck` and `npm test`. Passes `version` and `prerelease` to the later jobs. Dependency installation (which runs install scripts) is isolated here so the privileged release job never executes them. |
| `release` | `verify` | `contents: write`, `id-token: write`, `attestations: write` | Computes the plugin build ID with `src/buildId.ts`, runs `npm pack`, writes `SHA256SUMS` (`sha256sum *.tgz`), attests build provenance for the tarball, and creates the GitHub Release with the tarball and `SHA256SUMS`, `--title` set to the tag, a body of the `Build ID: ...` line, a blank line and the matching `## [X.Y.Z]` section from `CHANGELOG.md` (extracted by `.github/scripts/release-notes.sh`), `--generate-notes` so GitHub appends its Full Changelog link, and `--prerelease` when the guard said so. |
| `publish-npm` | `release` | `contents: read`, `id-token: write` | Picks the npm dist-tag and runs `npm publish --provenance --access public` (adding `--tag next` when the version has a hyphen). A separate job, so an npm failure never blocks the GitHub Release above. |

The workflow also has a `concurrency` group per tag with `cancel-in-progress: false`, so two
pushes of the same tag do not run a release at the same time.

**Tag guard** (the `verify` job):

- The tag must match `^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$`.
- Stripping the leading `v` must give exactly the version in `package.json`.
- `CHANGELOG.md` must contain a line starting with `## [X.Y.Z]` for that version.

Any of these failing stops the run before anything is packaged or published.

**Prerelease rule:** a version that contains a hyphen is a prerelease. For it the guard sets
`prerelease=true` and the GitHub Release is created with `--prerelease`; any other version is a
normal release. `0.x` is not special: `0.2.0` is a normal release, like `1.2.0`.

**npm dist-tag rule:** the same hyphen test picks the npm tag: a hyphenated version (for example
`0.2.0-beta.1`) is published to npm under `next`; any other version, including `0.2.0`, is
published to npm under `latest`. The two rules agree, so a prerelease is a prerelease on both
GitHub and npm.

The `publish-npm` job authenticates through npm trusted publishing (see below); no token is stored
in the repository.

All three actions are pinned to commit hashes (the version is in a comment on each line), and no
job uses a dependency cache. The release helpers live in `.github/scripts/`, which
`package.json`'s `files` list does not ship, so they are not in the npm package.

**Release notes.** `.github/scripts/release-notes.sh <version> [changelog]` prints the body of
the `## [<version>]` section of the changelog (heading line excluded, up to the next section
heading or the first link reference, with blank lines trimmed). The `release` job uses it for the
GitHub Release body and fails the run if the section is missing or empty.
`.github/scripts/test-release-notes.sh` tests it against the real `CHANGELOG.md`.

## Releasing a version

Do these in order.

1. **CHANGELOG.** Move the notes under `## [Unreleased]` into a new section for the version:
   replace the `## [Unreleased]` heading with `## [X.Y.Z] - YYYY-MM-DD` (the release date), and
   update the link references at the bottom of the file (`[Unreleased]` compares from the new
   tag, and add/repoint `[X.Y.Z]` to the new `releases/tag/vX.Y.Z` URL).
2. **package.json.** Set `"version"` to `X.Y.Z`.
3. **Local checks.** Run `npm test` and `npm run typecheck`.
4. **Live permission check.** Run `node test/e2e/permissions.ts`. It makes no model calls, so it
   is free. It exits with code 2 unless the server is running this checkout, so run
   `node scripts/reinstall.ts` first (it points the global plugin entry at the checkout).
5. **Manual end-to-end test.** Run the manual test described in the README. It spends tokens, so
   it is a human gate: do not tag until it passes. The end-to-end test also checks that the
   running build matches this checkout and stops before spending tokens if it does not.
6. **Commit and push main.**
7. **Tag.** `git tag vX.Y.Z` then `git push origin vX.Y.Z`.
8. **Watch the Release workflow** on the repository's Actions tab.
9. **Check the GitHub Release** has the `.tgz` tarball, `SHA256SUMS`, the `Build ID` and the
   changelog section for the version in the notes.
10. **Confirm the Build ID matches** what `node scripts/reinstall.ts` reports after installing
    that release.

### If a release is bad

A published npm version can never be changed. Fix forward with the next patch version, and
`npm deprecate` the bad one pointing at the fix. The GitHub Release and the tag may be deleted
**only** if npm has not been published yet — once npm has it, leave the tag and Release in place
so the published artifact keeps matching.

## One-time setup

### GitHub settings (already applied; check them under Settings if in doubt)

These were switched on through the GitHub API for this repository:

- **Code security:** Dependabot alerts, Dependabot security updates, secret scanning with push
  protection, private vulnerability reporting (what [SECURITY.md](../SECURITY.md) tells reporters
  to use), and code scanning "default setup" (CodeQL, JavaScript/TypeScript and GitHub Actions).
- **Actions > General:** workflow permissions are read-only by default; each job in the release
  workflow opts in to the writes it needs. Actions cannot approve pull requests.
- **Rulesets:** `protect-main` blocks deletion and force-push on the default branch.
  `protect-release-tags` restricts creating, updating and deleting `v*` tags, with the repository
  admin role allowed to bypass.
- Required status checks on `main` can be added once a CI workflow exists; the release workflow
  only runs on tags, so it cannot serve as a pull-request check.

### npm

The package `opencode-complexity-orchestrator` is published on npm. `0.1.0-rc.3` was the first
version, published from this workflow with a granular token, and trusted publishing was set up
afterwards. The steps below are kept for reference (for example for a fork or a new package).

1. **First publish needs a token.** A trusted publisher can only be configured for a package that
   already exists on the registry, so the first release must authenticate with a token. Create a
   granular npm access token and store it as the repository secret `NPM_TOKEN` (**Settings >
   Secrets and variables > Actions**). It needs read and write permission and **Bypass two-factor
   authentication** ticked, or npm answers `403 Forbidden` (two-factor authentication is required).
   Because the package does not exist yet, the token cannot be limited to it. This requires
   `NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}` on the publish step and `registry-url` on the
   setup-node step, which the workflow no longer has.
2. **Then switch to trusted publishing.** After the first publish, run (npm 11.15 or newer and
   two-factor authentication on your account are required; `npx npm@^11.15.0` works if your
   installed npm is older):

   ```sh
   npm trust github opencode-complexity-orchestrator --file release.yml --repo paolo-depa/opencode-complexity-orchestrator --allow-publish
   ```

   npm does not check the configuration when you save it, so a wrong workflow filename only shows
   up as an authentication error on the next publish. The configuration must complete a first
   successful publish within 2 days or it expires. `npm trust` needs a real login session
   (`npm login`, then log out afterwards), not a token, and you must answer `y` at its prompt. Publishing through trusted publishing needs
   npm 11.5.1 or newer; the `publish-npm` job prints the npm version it runs with.
3. **Then drop the token.** Delete the `NPM_TOKEN` secret and revoke the token on npm. The
   workflow already has no `NODE_AUTH_TOKEN` line. In the package settings you can also choose
   "Require two-factor authentication and disallow tokens".

### Things seen on the first publish

- The registry takes a few seconds to show a new version. `npm view` right after the publish
  can return 404, or only the placeholder `0.0.0-stage` that npm creates for a new package.
  Wait and look again before concluding that the publish failed.
- The first publish also set `latest` to that version, in addition to `next` for a prerelease.
- npm 10.x reports `invalid attestation ... Someone might have tampered` from `npm audit
  signatures` for this package. That is the old client failing to read the newer provenance
  format: npm 11 (for example `npx npm@^11.15.0 audit signatures`) verifies it, and the tarball
  is byte-identical to the GitHub Release asset.

## Verified against current documentation and the live service

- `gh release create` prepends `--notes` text to `--generate-notes` output (`gh release create
  --help` says so), so the build ID and the changelog section appear at the top of the release
  body and GitHub's Full Changelog link follows them.
- The pinned action versions were the latest releases when this was written. Dependabot proposes
  updates to the pinned hashes.
- Trusted publishing requirements and the `npm trust` command are as described above, from npm's
  documentation.

## Not verified

- That the workflow runs end to end. It has not run yet: the first tag is its real test.
- That `opencode plugin add opencode-complexity-orchestrator@latest` resolves the package; it
  cannot be tried until the first publish.
- The exact flags of `gh attestation verify`. To check the attestation, run GitHub's
  `gh attestation verify` on the downloaded tarball with this repository as the owner/repo
  argument, and check its `--help` for the current flags.
