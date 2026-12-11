# Release preparation for 2.0.0

The update verifier already pins the public key matching your existing Mac release key. Keep its private half and an encrypted backup under your control. The automated tests generate independent, temporary Ed25519 keys.

## GitHub setup before tagging

1. Enable two-factor authentication for your GitHub account.
2. Protect the default branch with required review. Add an active tag ruleset for `v*` restricting tag creation, updates, and deletion to release maintainers.
3. Create the GitHub Actions environment `release`, limit deployments to `v*` tags, and require a trusted reviewer. From your signing machine, add the environment secret using your existing key’s actual path.

```sh
gh secret set CCU_RELEASE_PRIVATE_KEY --repo abdullah-alhar/claude-count-usage --env release < "/path/to/key-directory/private.pem"
```

4. Enable private vulnerability reporting in repository settings so the reporting button described in SECURITY.md is available.

## Release verification

The release workflow builds the version-pinned installer payload, fills the four launcher hashes, signs the update ZIP, and runs artifact verification before publishing. Use the launchers produced by the release build. Test install, update approval, uninstall cancellation, and verified restore on disposable macOS and Windows installations before publishing.

See [the 2.0.0 changelog](CHANGELOG.md) for the installer, update, privacy, and UI changes.

Local verification covered the automated suite and the unsigned package build. The production signing secret, GitHub protection settings, and live native installs still need owner verification. The official macOS feed pointed to downloads.claude.ai. The Windows redirect could not be resolved from this machine, so the downloader keeps Google Cloud Storage outside the allowlist.
