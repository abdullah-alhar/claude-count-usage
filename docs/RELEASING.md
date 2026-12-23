# Releasing

## Publish a version

1. Set the version and rebuild. Commit the version files and the payload together.

   ```sh
   npm run set-version -- X.Y.Z
   npm run build
   go run ./cmd/genpayload . payload/files
   ```

2. Add the version to `CHANGELOG.md`. Merge after the pull request checks pass.
3. Merge. If the version on `main` is not released yet, the Release workflow tests, builds, signs, tags and publishes it as the latest version. If it is already released, nothing is published.

   This needs the "Release tags" rule to allow new tags (GitHub: Settings, Rules, Rulesets, "Release tags", untick "Restrict creations"). Moving and deleting tags stays blocked. While creations are restricted, the run stops with HTTP 422 and an admin must push the tag:

   ```sh
   git fetch origin
   git tag vX.Y.Z origin/main
   git push origin vX.Y.Z
   ```

The app has to be built on a Mac, so the workflow asks for an Intel and an Apple Silicon one and uses whichever GitHub provides. If a Mac test fails, nothing is published. If GitHub has no Mac at all, nothing is published either: press "Re-run failed jobs" later. A run can show red because one Mac was missing and still publish.

To resume a draft, rerun the workflow. If the tag points to another commit, the workflow stops.

## Before you merge a new version

Test install, launch, update, repair and uninstall on spare machines, not on the Claude you use. `scripts/verify-mac.sh` checks a patched Mac app.

## One-time GitHub setup

- Turn on two-factor authentication, and protect `main` with required review.
- Limit `v*` tags to maintainers.
- Create an environment called `release` with a required reviewer, and add the signing key to it:

  ```sh
  gh secret set CCU_RELEASE_PRIVATE_KEY --repo abdullah-alhar/claude-count-usage --env release < "/path/to/private.pem"
  ```

- Keep an encrypted backup of the key. Installed copies accept only updates signed with it.
- Turn on private vulnerability reporting, which `SECURITY.md` links to.

## What builds what

| Script | Output |
|---|---|
| `scripts/build-package.js` | `ccu-extension.zip`, `ccu-installer.zip`, and the install scripts with version and hash filled in |
| `scripts/build-migration-installers.sh` | `Mac.installer.zip`, `windows.installer.zip` |
| `scripts/build-native-installers.sh` | The three `Claude-Count-Usage` ZIPs, the CLI files and their checksums |
| `scripts/build-go-release.sh` | CLI files and checksums only |
| `scripts/build-cli-launchers.sh` | Small launchers for the install scripts |
| `scripts/make-manifest.js` | `latest.json` |
