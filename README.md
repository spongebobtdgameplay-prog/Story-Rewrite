# Story Rewrite

Story Rewrite is a browser puzzle game where players cross out sentences to change dangerous stories. The game includes accounts, server-side progress, limited lives, multiplayer room codes, synchronized sentence voting, group chat, and an audio system.

## Main files

- `index.html` — routes signed-in players to the game and new sessions to account creation
- `auth.html` / `auth.js` — account registration and sign in
- `main.html` / `main.js` — home screen
- `levels.html` / `levels.js` — world and chapter map
- `dialog.html` / `dialog.js` — single-player and multiplayer gameplay
- `multiplayer.html` / `multiplayer.js` — create/join game codes, lobby, ready states, player list, group chat
- `network.js` — REST and Socket.IO client helpers
- `server-config.js` — deployed backend URL for a separate static frontend
- `audio.js` — background music and sound engine with a built-in procedural soundtrack
- `server.js` — Node HTTP, account, save, lives, validation, chat, and Socket.IO multiplayer server
- `server-chromium-mcp.js` — authenticated remote MCP endpoint and Chromium test job controller
- `scripts/chromium-smoke-test.js` — self-hosted production-site Chromium diagnostics
- `stages.json` — five worlds and fifty stages
- `looks.css` / `game-ui.css` / `multiplayer.css` — UI styling
- `AUDIO_SOURCES.md` — optional external audio sources and expected filenames

## Run the full game locally

Install dependencies:

```bash
npm install
```

Start the server:

```bash
npm start
```

Open:

```text
http://localhost:57410
```

The same Node server hosts the frontend, REST API, account database, and Socket.IO connection, so `server-config.js` can stay blank for local testing.


## Chromium browser diagnostics

The manual command remains:

```bash
npm run test:browser:chromium
```

Run it in the Render Shell to execute the production-site browser test directly. It starts self-hosted Chromium with Playwright, visits the live website, records browser/network errors and visual-trace measurements, and captures screenshots. The test creates a real temporary multiplayer room only after the dedicated test account signs in; it leaves through the game's normal control and relies on the existing empty-room cleanup.

For authenticated login and lobby testing, configure these environment variables once on the Render backend:

```text
CHROMIUM_TEST_USERNAME=<dedicated Story Rewrite test account username>
CHROMIUM_TEST_PASSWORD=<dedicated Story Rewrite test account password>
```

Without them, the runner can still inspect the public/auth page, but multiplayer testing is skipped. The runner does not accept room codes or trust-pass values from the caller.

## Remote Chromium MCP endpoint

The Render backend exposes a remote, stateless MCP Streamable HTTP endpoint:

```text
https://story-rewrite-backend.onrender.com/mcp
```

Set `STORY_REWRITE_MCP_TOKEN` to a high-entropy bearer secret in the Render environment. Never commit this token or place it in browser-side JavaScript. Optional allowlists are:

- `STORY_REWRITE_MCP_ALLOWED_HOSTS` — comma-separated hostnames; defaults to `story-rewrite-backend.onrender.com`
- `STORY_REWRITE_MCP_ORIGINS` — comma-separated exact origins; defaults to ChatGPT web, OpenAI Platform, and local MCP Inspector

The endpoint supports MCP protocol revision `2026-07-28` and legacy Streamable HTTP versions `2025-11-25`, `2025-06-18`, and `2025-03-26`.

Available tools:

- `run_chromium_test` — starts the fixed `npm run test:browser:chromium` command and returns a run ID
- `list_chromium_test_runs` — lists recent runs
- `get_chromium_test_status` — checks state, exit code, and screenshot names
- `get_chromium_test_report` — returns the report, browser errors, visual trace, and logs
- `get_chromium_test_screenshot` — returns a stored screenshot as MCP image content

The runner is launched with a fixed argument list and `shell: false`. MCP does not accept shell commands, executable paths, arbitrary URLs, credentials, or environment overrides. It allows one active Chromium run, applies a start cooldown and hourly limit, and retains a bounded number of recent reports/screenshots in process memory. A Render service restart clears this in-memory run history.

To test the endpoint with MCP Inspector:

```bash
npx @modelcontextprotocol/inspector
```

Choose Streamable HTTP, enter the endpoint URL, and configure the bearer token as an Authorization header. Run `run_chromium_test`, then inspect it using the returned run ID with the status, report, and screenshot tools.

Run MCP endpoint protocol/authentication tests with:

```bash
npm run test:mcp:protocol
```

ChatGPT custom MCP connection availability depends on account and workspace settings. The endpoint can also be tested using other compatible MCP clients.

## Accounts and saves

Accounts are required for gameplay. Passwords are stored as Argon2id hashes using a random salt. Existing scrypt hashes remain verifiable and are upgraded to Argon2id after the account owner successfully signs in. Progress is stored server-side.

Authentication uses two independent opaque credentials: a session credential and a bearer authorization credential. The backend creates both at sign-in, stores only keyed digests, and requires the pair for API and Socket.IO authentication. The browser holds them only in the top-level shell's closure-backed memory module; they are not placed in cookies, `localStorage`, or `sessionStorage`. Reloading or closing the tab clears the credentials and requires sign-in again. The credentials have a 30-day idle lifetime and a 90-day absolute lifetime.

The database supports multiple independent sessions per account. The current logout operation revokes only the current session. A future "revoke other sessions" action is intentionally not included yet; when added, the server must require a fresh password check before revoking other sessions.

## Lives

Each account starts with three lives. A failed survival check removes one life and shows the stage's bad aftermath. At zero lives the player can revive when available or return to the chapter map. Multiplayer uses three shared team lives.

## Multiplayer

Multiplayer supports up to four players.

1. Sign in.
2. Open `multiplayer.html`.
3. Create a game or enter a six-character game code.
4. Players use group chat and ready up.
5. The host starts the story.
6. Each sentence is selected by votes. A majority vote crosses the sentence out.
7. The host submits the team rewrite for server validation.

Rooms survive normal page navigation long enough for players to reconnect when moving from the lobby into a story level.

## GitHub Pages

GitHub Pages can still host the frontend, but the Node/WebSocket backend must run on a server that can execute Node and accept WebSocket connections. For a Pages deployment, deploy `server.js`, then set the backend address in:

```javascript
window.STORY_REWRITE_SERVER_URL = "https://your-backend.example.com";
```

inside `server-config.js`.

Set these environment variables on the backend:

```text
SESSION_SECRET=<persistent random value of at least 32 bytes>
ALLOWED_ORIGINS=https://spongebobtdgameplay-prog.github.io
DATA_DIR=<persistent server directory>
```

Keep the production `SESSION_SECRET` unchanged across deploys. The Render blueprint generates it once; do not regenerate it on every startup or deploy. Rotating it invalidates existing signed sessions. In local development, the server may use a temporary secret when `SESSION_SECRET` is omitted, and local sessions will not survive a restart.

Account records also receive a permanent random UUID. Existing rows are backfilled once, and the UUID is used as the JWT subject instead of deriving an ID from the username.

Use persistent storage for `DATA_DIR` if the hosting provider has an ephemeral filesystem.

## Audio

The game already produces continuous original ambience through the Web Audio API. There are distinct procedural presets for the menu, multiplayer lobby, Fromville, Neon Exorcists, Blackthorn Manor, Spirit Grove, False City, and danger states. UI, story, multiplayer, failure, life-loss, and success sounds also have synthesized fallbacks.

If real MP3/WAV files are later added under the expected `music/` and `sounds/` paths, the engine automatically uses those instead. See `AUDIO_SOURCES.md` for optional source candidates and licensing notes.
