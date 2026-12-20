# Usage left

See how much AI allowance you have left, when it resets, and which local runtimes are ready. Click a summary to filter the dashboard, switch between countdowns and reset times, or open **Widget** for a compact view.

Use **Manage tools** to choose what appears in cards, counts and the widget. Live mode initially hides Ollama and LM Studio when other tools are detected. Preferences stay in this browser. Hidden tools still refresh. Idle runtimes are excluded from Attention. Live readings update in place every five minutes and when you return to stale readings.

![Usage left dashboard with fictional sample readings](docs/preview.png)

## Try it locally

Use Node.js 22 or newer and npm. The commands below use a Mac or Linux shell.

```sh
npm ci
npm run preview
```

Open [127.0.0.1:3000](http://127.0.0.1:3000). Preview mode uses fictional data and skips the collectors.

## Read usage on your Mac

Run this on the Mac where the tools are signed in. Stop the preview first if it is using the same port.

```sh
npm run build
npm run live
```

For development, `npm run dev` also enables live readings on macOS. The production command `npm start` uses sample data. All scripts bind to 127.0.0.1. On other platforms or without usable readings, the dashboard shows labeled sample data.

**Keep the live server local.** It has no authentication. Do not forward its port, expose it through a tunnel, or deploy it with credentials. Other processes on the same computer can query it. Only run it with trusted local tools and configuration.

The widget belongs to the dashboard tab. Keep the tab open. Browsers supporting Document Picture-in-Picture can float the widget above other windows. Others use a pop-up. Expand a row to see individual limits.

## What the server reads

| Tool | Source |
| --- | --- |
| Claude Code | File-based sign-in and Anthropic usage, with Claude desktop history as a fallback |
| Codex | Local sign-in and ChatGPT usage, with the newest session’s rate-limit events as a fallback |
| Grok Build | Grok or Cursor usage CLI. Cursor shares this allowance |
| Antigravity | Usage CLI quota groups and their individual reset windows |
| OpenCode | OpenCode Go, OpenRouter limits or credits, and DeepSeek balances. Local models are excluded |
| oMLX | Local status, model count and available model memory |
| Ollama and LM Studio | Local CLI status and loaded model counts |

OpenCode checks active plaintext credentials in its existing read-only SQLite store, auth JSON, provider settings and standard provider environment variables. Duplicate keys are checked once per provider. Key numbers reflect the order found and may change. Account balances can be shared across keys, so the dashboard never adds them together. Unsupported providers have no readings.

Live mode contacts the corresponding usage endpoints and runs installed CLIs under your user account. The dashboard has no Keychain lookup or token decryption. It returns usage summaries to the browser and keeps credentials on the server. Third-party CLIs manage their own sign-ins.

Readings are cached in memory for up to 60 seconds. **Refresh** requests a new reading. The page checks for expired windows every 15 seconds and requests an update after a reset. Claude shows both usage and remaining allowance. When using Claude desktop history, the dashboard checks the local file every minute and on focus. The recorded time is when Claude saved the reading, which can be older than the dashboard's update time.

## Development checks

```sh
npm test
npm run lint
npm run build
```

Tests use synthetic credentials and simulated provider responses.
