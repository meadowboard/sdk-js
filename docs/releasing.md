# Releasing

`@meadowboard/sdk` is released from the tip of `main` with the manual `release` workflow (Actions → release → Run workflow), or from the command line:

```sh
gh workflow run release.yml -R meadowboard/sdk-js                     # the computed version
gh workflow run release.yml -R meadowboard/sdk-js -f dry_run=true     # only show it
gh workflow run release.yml -R meadowboard/sdk-js -f version=1.0.0    # choose it
```

## Version

The version follows from the [Conventional Commits](https://www.conventionalcommits.org/) on `main` since the last `vX.Y.Z` tag (`scripts/release/next-version.sh`). Pull requests are squash-merged, so each commit is one pull request title:

| Commits since the last release | Bump |
|---|---|
| a breaking change (`feat!:`, `fix!:`, … or a `BREAKING CHANGE:` footer) | major, or minor before 1.0.0 |
| at least one `feat:` | minor |
| anything else (`fix:`, `docs:`, `chore:`, …) | patch |

The `version` input overrides it, for 1.0.0 or a pre-release such as `0.4.0-rc.1`; it must be newer than the last release. A version with a pre-release suffix goes to the `next` dist-tag on npm and is published as a GitHub pre-release.

The tag is the source of truth: the workflow writes the version into `package.json` before it packs, and the `version` field in the repository is not kept up to date.

## What the workflow does

1. Works out the version and the notes, and refuses to go on when the tag exists, when it doesn't run on the tip of `main`, or when any workflow that ran for that commit on `main` hasn't passed. With `dry_run` it stops here; the version and the notes are in the run's summary.
2. Builds and packs the package, and creates a draft GitHub release with the tarball attached. Its notes are the ones GitHub generates: every pull request with its author and number, new contributors and a link to the full changelog.
3. Publishes that tarball to npm with [provenance](https://docs.npmjs.com/generating-provenance-statements) through npm trusted publishing: npm trusts this repository's `release.yml` (package settings → Trusted publishing on npmjs.com), so no token is stored anywhere.
4. Publishes the release, which creates the `vX.Y.Z` tag.

If a step fails, the draft release shows how far it got. Delete the draft and run the workflow again; a version already on npm can't be published twice.

Versions follow semantic versioning independently of the specs release in `SPECS_VERSION`.
