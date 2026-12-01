# Ship unbuilt TypeScript sources; a release is a tag plus an npm publish

OpenCode loads the plugin's TypeScript directly, so there is no build step and what users run is exactly what is in the repo. A release is a git tag `vX.Y.Z` that must equal the version in `package.json`. A tag-triggered GitHub workflow runs the typecheck and tests, then publishes a GitHub Release with a tarball, checksums and a build attestation, and a separate job publishes the same sources to npm with provenance.

Considered options: bundling to JavaScript with a build step (an extra moving part, and the sources users run should be the sources in the repo, which the build ID hashes); distributing through git only (a bare git install never updates by itself, while `name@latest` from npm does); `npx` (not applicable, the plugin is not a command-line program).

Consequences: a published npm version can never be changed, only deprecated and superseded by a new one, so a bad release is fixed by releasing the next patch version.
