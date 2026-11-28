# DeepSeek Long-Chat Keep-Alive

> A Tampermonkey / Violentmonkey userscript that keeps your DeepSeek conversations active, so long threads don't become unusable after 7 days of inactivity.

The list of conversations is loaded automatically when you open `chat.deepseek.com`. **Manual mode is the default** — nothing happens until you click. In auto mode, only conversations that are *about to hit 7 days* are refreshed, **strictly one at a time** (no concurrency, no request bursts).

[中文](README.md) | English

![panel](shots/v21-auto.png)

## Features

- **Two modes**: manual (default) / auto. Set once, remembered across sessions.
- **Only touches what's about to expire**: auto mode targets conversations whose idle time is ≥ `7 − lookahead` days (default 6). Manual mode processes every conversation in your list.
- **Serial, never parallel**: one request per conversation, 2.5 s apart by default (1–60 s configurable) with jitter; a Stop button is always available.
- **Two refresh strategies**:
  - **Silent (default)**: re-sends the conversation's own pinned flag, which makes the server refresh its `updated_at`. **No message is added, no quota is consumed.**
  - Send a short message: posts `1` through the site's own proof-of-work gate (solver embedded in the script).
- **Saved allow-list**: all conversations from the last 7 days are listed and checked by default; uncheck any of them and hit Save. **New conversations join as checked automatically.**
- **Live list sync**: ~4 s after you create/switch a conversation, and periodically in background tabs.
- **Fully hideable**: the panel can disappear completely (`Alt+Shift+D` or the Tampermonkey menu brings it back), and the hidden state persists.
- **Efficient**: only the last 7 days are fetched (one request in practice), the allow-list is stored sparsely, at most 300 rows are rendered, and toggling a row doesn't rebuild the list.

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/) (or Violentmonkey).
2. Open [`dist/deepseek-keepalive.user.js`](dist/deepseek-keepalive.user.js) and click **Raw**, or drag the file into the browser window.
3. Open <https://chat.deepseek.com/> — a panel appears in the bottom-right corner.

> Chrome 138+ / Edge requires enabling **Allow user scripts** on the Tampermonkey extension details page.

## Usage

| Control | What it does |
|---|---|
| Manual / Auto | Manual: run only on click. Auto: one pass shortly after page load, then a check every minute |
| 立即保活 (Refresh now) | Runs the allow-list; shows `3/19 · title` progress and a Stop button |
| 刷新列表 (Reload list) | Re-fetches the conversation list immediately |
| Allow-list | Click a row to toggle, then Save. Both modes follow the saved list |
| Hide | Panel disappears entirely; `Alt+Shift+D` or the menu restores it |
| Settings | Lookahead days, strategy, serial interval, auto-start delay, list refresh interval |
| Log | Collapsible; every action and failure reason |

Tampermonkey menu: run once / toggle mode / hide panel / collapse panel / reset settings.

## How it works

Every conversation on the DeepSeek web app has an `updated_at` timestamp, and the sidebar is sorted by it. The script:

1. reads the conversation list and works out which conversations are inside the 7-day window and how long each has left;
2. for each target, sends one "activity" request:
   - **silent**: `POST /api/v0/chat_session/batch_update_pinned` with the conversation's *current* pinned value — the server bumps `updated_at`, while content and pin state stay untouched;
   - **message**: `POST /api/v0/chat/completion` after solving the PoW challenge with the embedded wasm solver, then reads until `event: close`.

Endpoint notes, field shapes and the PoW contract are in [docs/REVERSE-NOTES.md](docs/REVERSE-NOTES.md).

## FAQ

**Will it spam my conversations?** No — the silent strategy adds nothing. Only if you switch the strategy to "send a short message" does anything get written.

**Does it cost quota?** Silent: no. Message: yes, one normal turn.

**Will I get rate-limited?** The script is serial by design with jittered delays. Keep the lookahead at 1–2 days to spread work out.

**Does it work when the browser is closed?** No. Userscripts only run inside `chat.deepseek.com`; if the site isn't opened for 7 days, there is nothing to run.

**Why did a conversation jump to the top?** `updated_at` drives the sidebar order; any keep-alive approach shares this side effect.

## Privacy

- No telemetry, no third-party requests. Everything goes to `chat.deepseek.com`.
- It reuses your existing browser session (reads `userToken` from page `localStorage`).
- Settings and the allow-list live in the userscript manager's storage (`dska2.*`).

## Development

```bash
node build.js          # bundle src/*.tpl.js + research/sha3.wasm into dist/*.user.js
node --check dist/deepseek-keepalive.user.js
```

Publishing steps (GitHub + Greasy Fork): [docs/PUBLISHING.md](docs/PUBLISHING.md).

## Limitations

1. Requires an open browser tab on `chat.deepseek.com` from time to time.
2. The "7-day" behaviour is community-observed, not an official contract; the script keeps conversations active but cannot revive expired ones.
3. The silent strategy depends on `batch_update_pinned` bumping `updated_at`. If that ever changes, the panel will report "0 refreshed" and you can switch to the message strategy.
4. Web app only — no mobile app, no official API.

## License

[MIT](LICENSE). Not affiliated with DeepSeek.

## Acknowledgements

- [XiDee233/deepseekpro](https://github.com/XiDee233/deepseekpro) — web API surface, PoW flow and `userToken` handling.
- [cinebee111lagom/llm-prompt-queue](https://github.com/cinebee111lagom/llm-prompt-queue) — DeepSeek page automation reference.
