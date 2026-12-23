# Privacy Policy — Claude Count Usage

**Author: Abdullah Alhar**
**Version: 2.0.2**

---

## What This Extension Does

Claude Count Usage tracks how much of your Claude.ai token quota you have used. It shows two things only:

1. **Usage bars in the sidebar, header, or message box** — Session (5h window) and Weekly percentage with progress bars and reset timers
2. **Top-bar stats** — Conversation context length in tokens, credit cost of the next message, and cache expiry time

---

## What Data Is Collected

**Nothing is collected. None of your usage or conversation data ever leaves your device.**

The tracker processes usage readings and token counts inside Claude Desktop. No analytics service is contacted. The tracker also makes the following external requests.

- **Update check (on by default, can be turned off):** a plain `GET https://api.github.com/repos/abdullah-alhar/claude-count-usage/releases/latest` every 12 hours, or when you click *Check now*. If the release ships an update manifest (`latest.json`), the same check also reads it to show the changelog and enable the one-click update. Nothing is sent with these requests — no identifiers, no usage data, no cookies. GitHub sees an ordinary request from your IP address, as with any web page. Turn it off under **Settings → More options**; the manual button still works.
- **Installing an update (automatic in Claude Desktop, can be turned off):** the tracker downloads the release's `ccu-extension.zip` from GitHub and installs it when you quit Claude. If you click *Update now*, it asks you to confirm and installs right away. Either way it checks the release SHA-256 and verifies the detached Ed25519 signature with the public key included in the installed tracker, then writes it to your own user folder. No account data or usage information is included or sent.

| Data | What happens to it |
|---|---|
| Session / weekly usage % | Stored **locally** in the extension's local storage only. Never sent anywhere. |
| Conversation token counts | Counted locally using the o200k tokenizer. Only the **number** is stored — never the text. |
| Your message text | Tokenized locally to compute size. **Immediately discarded** after counting — never stored, never sent. |
| Attached files | Only a boolean flag ("attachments present") is noted. File content is never read or stored. |
| Conversation text / AI replies | Read temporarily to count tokens. **Never stored, never sent.** |

---

## Desktop tools and scheduled repair

The native installer, Go CLI and Node.js installers inspect local app files, versions and installation paths. Installation and repair commands that download Claude Desktop contact Anthropic and its download servers. Those servers can see your IP address and the requested platform or download. Scheduled self-heal uses local files and does not download Claude Desktop.

The tools may keep local backups, runtime files and repair logs under the ClaudeCountUsage data folder. These files are separate from extension storage. Review local paths and diagnostics before sharing a report.

## Debug logs

Tracker debug logging and detailed network diagnostics are off by default. You can enable them in **Settings → More options**. Detailed diagnostics keep redacted request metadata on your device. Request and response bodies, cookies, authorization values, and conversation text are excluded. Copying a diagnostic report places it on your clipboard. Claude Desktop also writes a local startup timing log with redacted details.

## What the Extension Reads

The extension observes network requests **only** on `claude.ai` — the same requests the app already makes:

- `GET /api/organizations/*/usage` — reads your session and weekly usage percentages
- `POST /api/organizations/*/chat_conversations/*/completion` — reads the SSE stream to detect when a reply ends (no content is stored)
- `GET /api/organizations/*/chat_conversations/*` — reads conversation structure for accurate token counting

The extension **reads** these responses. It does **not** modify them, block them, or send them elsewhere.

---

## What This Extension Does NOT Do

- ✅ Does **not** send any usage or conversation data to external servers
- ✅ Does **not** use analytics, telemetry, or tracking of any kind
- ✅ Does **not** store message content, conversation text, or file content
- ✅ Does **not** include any donation prompts, ads, or promotional code
- ✅ Does **not** require an account, login, or API key to function

---

## Permissions Explained

| Permission | Reason |
|---|---|
| `storage` | Save usage percentages and UI preferences locally on your device |
| `tabs` | Find the claude.ai page to send usage updates to |
| `scripting` | Pass timers and notifications to the Claude Desktop app (it has no native extension alarms) |
| Host: `claude.ai` | Read your usage and conversation structure |
| Host: `api.github.com` | The optional update check described above |
| Hosts: `github.com`, `objects.githubusercontent.com`, `release-assets.githubusercontent.com` | Reads the release's `latest.json` and downloads updates |
| Host: `raw.githubusercontent.com` | Requested, but not used by the extension at present |

---

## Data Retention & Deletion

The following applies to the tracker’s local extension storage. Desktop tool files and logs are described separately above.

- You **uninstall** the extension
- Cache entries **expire** automatically:
  - Conversation data: 60 minutes
  - Usage percentages: refreshed every 2 minutes, when you return to the window, or on next message

---

## Contact

This extension is maintained by **Abdullah Alhar**.
For issues or questions, open an issue on the GitHub repository.
