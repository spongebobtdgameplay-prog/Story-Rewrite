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
- `server-account-lifecycle.js` — transactional account soft deletion and credential revocation
- `scripts/chromium-smoke-test.js` — self-hosted production-site Chromium diagnostics
- `stages.json` — five worlds and fifty stages
- `looks.css` / `game-ui.css` / `multiplayer.css` — UI styling
- `global-module.css` / `global-module.js` — shared native-CSS gradient registry and single repair engine
- `AUDIO_SOURCES.md` — optional external audio sources and expected filenames

## Gradient rendering

GlobalModule uses one native-CSS rendering path. Registered multi-layer surfaces are compiled to CSS linear/radial gradients; one MutationObserver reconciles inserted surfaces and page-theme changes. Gradients are not copied to canvas/PNG images, swapped on hover or focus, or repainted on resize. Gameplay scene and board gradients remain native CSS as well.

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

## Browserbase cloud browser

The optional Browserbase startup check uses the same dedicated test account configured for the self-hosted Chromium runner. When `BROWSERBASE_TEST_ON_START=1` and both `CHROMIUM_TEST_USERNAME` and `CHROMIUM_TEST_PASSWORD` are present, it logs in, verifies `/api/me`, checks logout, signs in again, and runs the shell-gradient route sweep. It does not register or delete that configured account.

`BROWSERBASE_TEST_ACCOUNT_FLOW=1` can force the account-flow check to run. Disposable registration/deletion testing is separate and requires the explicit `BROWSERBASE_TEST_DISPOSABLE_ACCOUNT_FLOW=1` opt-in; it never uses the configured Chromium account.

## Browserbase browser tools through the MCP endpoint

The same authenticated `/mcp` endpoint now exposes Browserbase's hosted browser tools through the Render backend. The Render server reads `BROWSERBASE_API_KEY`; the key is never returned to the MCP client or committed to the repository.

- `browserbase_start_session` creates a Browserbase session only when explicitly called. Session creation consumes Browserbase browser time.
- `browserbase_navigate` accepts only HTTPS pages on `storyrewritegame.com`, `www.storyrewritegame.com`, and `story-rewrite-iota.vercel.app`.
- `browserbase_act` performs a user-requested interaction on the current game page.
- `browserbase_observe` and `browserbase_extract` inspect the current page.
- `browserbase_end_session` closes the specified session.

Pass the returned `sessionId` to every subsequent Browserbase tool call. Close the session when finished. The bridge applies an hourly session-start limit and does not expose arbitrary browser URLs or shell commands. These tools use the Browserbase cloud browser; the existing `run_chromium_test` family remains a separate self-hosted Chromium diagnostic runner.

Set `BROWSERBASE_TEST_ON_START=0` to prevent the legacy optional startup smoke test from creating Browserbase sessions automatically. The MCP browser session is always on demand.

## Remote Chromium MCP endpoint

The Render backend exposes a remote MCP Streamable HTTP endpoint:

```text
https://story-rewrite-backend.onrender.com/mcp
```

ChatGPT uses OAuth 2.1 authorization with PKCE. The authorization server publishes:

- `/.well-known/oauth-protected-resource`
- `/.well-known/oauth-authorization-server`
- `/oauth/register`, `/oauth/authorize`, `/oauth/token`, and `/oauth/revoke`

Set `STORY_REWRITE_MCP_TOKEN` to a high-entropy private access key in Render. It is used only on the same-origin authorization consent page (and for direct MCP Inspector testing); ChatGPT receives time-limited OAuth bearer tokens. The access key is never committed to the repository. The OAuth server stores client registrations, authorization codes, access-token hashes, and refresh-token hashes in PostgreSQL. Access tokens expire after one hour and refresh tokens rotate, with a 30-day lifetime.

The authorization screen requires the private access key and explicit consent. OAuth uses authorization-code flow, S256 PKCE, exact ChatGPT callback URL allowlisting, resource/audience checks, rotating refresh tokens, and revocation. Tools advertise their scopes: `chromium:run` for starting a test and `chromium:read` for listing runs and retrieving reports/screenshots.

Available MCP tools:

- `run_chromium_test` — starts the fixed `npm run test:browser:chromium` command and returns a run ID
- `list_chromium_test_runs` — lists recent runs
- `get_chromium_test_status` — checks state, exit code, and screenshot names
- `get_chromium_test_report` — returns the report, browser errors, visual trace, and logs
- `get_chromium_test_screenshot` — returns a stored screenshot as MCP image content

The runner is launched with a fixed argument list and `shell: false`. MCP does not accept shell commands, executable paths, arbitrary URLs, credentials, or environment overrides. It allows one active Chromium run, applies a start cooldown and hourly limit, and retains a bounded number of recent reports/screenshots in process memory. The browser runner also uses a shared filesystem lock, so a manual Render Shell run and an MCP-triggered run cannot overlap. A Render service restart clears in-memory run history; the persistent browser profile and PostgreSQL OAuth records remain.

To test the endpoint with MCP Inspector:

```bash
npx @modelcontextprotocol/inspector@latest
```

Choose Streamable HTTP, enter the endpoint URL, and configure the bearer access key as an Authorization header. Run `run_chromium_test`, then inspect it using the returned run ID with the status, report, and screenshot tools.

Run MCP endpoint and authorization metadata tests with:

```bash
npm run test:mcp:protocol
```

To connect in ChatGPT, create a custom MCP server using the endpoint URL above and choose OAuth authentication. Complete the Story Rewrite authorization page with the private MCP access key and approve the requested diagnostic permissions. Workspace permissions and security settings determine whether custom MCP servers can be added and used.

## Accounts and saves

Accounts are required for gameplay. Passwords are stored as Argon2id hashes using a random salt. Existing scrypt hashes remain verifiable and are upgraded to Argon2id after the account owner successfully signs in. Progress is stored server-side.

Authentication uses two independent opaque credentials: a session credential and a bearer authorization credential. The backend creates both at sign-in, stores only keyed digests, and requires the pair for API and Socket.IO authentication. The top-level shell keeps the live credentials in closure-backed memory; a matching Secure, HttpOnly, SameSite cookie lets a reload restore the session without exposing the credential values to browser scripts or storing them in `localStorage` or `sessionStorage`. Logging out revokes the current session and clears the cookie. The credentials have a 30-day idle lifetime and a 90-day absolute lifetime.

Deleting an account sets its `deleted_at` timestamp instead of removing the account row, revokes all of that account's sessions and multiplayer trust passes, clears its authentication cookies, and disconnects its active sockets. Deleted usernames remain reserved, and deleted accounts cannot sign in again. Exact username searches in the Social player index show a public `Account deleted` tombstone for deleted usernames; the result exposes no profile, progress, presence, or messaging data. Prefix searches do not enumerate deleted accounts.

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
