# Security policy

Only the latest released version of Claude Count Usage receives security fixes.

## Release verification

Download the standalone CLI and `ccu-checksums.txt` or the native installer ZIP and `ccu-native-checksums.txt` from the same project release. Compare the matching entry with `shasum -a 256 <file>` on macOS or `Get-FileHash <file> -Algorithm SHA256` in PowerShell. Stop if the values differ. These checksums detect mismatched files. The detached Ed25519 signature covers `ccu-extension.zip` only.

## Reporting a vulnerability

To report a security issue privately, open the repository’s **Security** tab and choose **Report a vulnerability**. Include the affected version, operating system, and observed behavior. Remove credentials and private conversation data before attaching logs. [Report a vulnerability](https://github.com/abdullah-alhar/claude-count-usage/security/advisories/new)
