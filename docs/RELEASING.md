# Releasing

## Publish a version

1. Set the version and rebuild. Commit the version files and the payload together.

   ```sh
   npm run set-version -- X.Y.Z
   npm run build
   go run ./cmd/genpayload . payload/files
   ```

2. Add the version to `CHANGELOG.md`. Merge after the pull request checks pass.
3. Create the tag yourself. The `v*` tag rule blocks the workflow from doing it, so runs on `main` fail with HTTP 422 until the tag exists.

   ```sh
   git fetch origin
   git tag vX.Y.Z origin/main
   git push origin vX.Y.Z
   ```

The tag starts the Release workflow. It runs the tests, builds and signs the packages, checks the uploaded files and publishes. To resume a draft, rerun the workflow of that tag. If the tag points to another commit, the workflow stops.

## Before you tag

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
| `scripts/build-native-installers.sh` | The four native ZIPs, the CLI files and their checksums |
| `scripts/build-go-release.sh` | CLI files and checksums only |
| `scripts/build-cli-launchers.sh` | Small launchers for the install scripts |
| `scripts/make-manifest.js` | `latest.json` |
