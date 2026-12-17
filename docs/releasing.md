# Releasing

`@meadowboard/sdk` is published to npm by the manual `release` workflow, from `main`:

1. Open a pull request that sets the new `version` in `package.json` and merge it.
2. Run the workflow (Actions → release → Run workflow), or `gh workflow run release.yml -R meadowboard/sdk-js`.

The workflow refuses a version that isn't a semantic version or is already tagged. It runs the same checks as CI, publishes the package with [provenance](https://docs.npmjs.com/generating-provenance-statements) through npm trusted publishing (no token is stored anywhere), then tags the commit `v<version>` and publishes a GitHub release with generated notes. A version with a pre-release suffix, such as `0.2.0-rc.1`, goes to the `next` dist-tag. Until v1 every GitHub release is marked as a pre-release.

npm trusts this repository's `release.yml` workflow as the publisher of `@meadowboard/sdk` (package settings → Trusted publishing on npmjs.com). npm only accepts that setting for a package that already exists, so a package's very first version is published with a short-lived granular token stored as the `NPM_TOKEN` repository secret. The workflow still attaches provenance. Once that version is out, add the trusted publisher and delete the secret and the token.

Versions follow semantic versioning independently of the specs release in `SPECS_VERSION`.
