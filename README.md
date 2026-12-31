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

GlobalModule is the shared gradient registry and repair engine for every Story Rewrite page, embedded route iframe, and dynamically inserted surface. It discovers native CSS gradients and pseudo-element layers without replacing authored artwork, and its observer handles new content and targeted style changes without running page-wide scans during gameplay typing, votes, timers, or focus changes.

The persistent shell owns the single viewport-sized page backdrop. When a route iframe becomes active, the shell's GlobalModule adopts that page's registered theme and marks the child document as shell-hosted; the child's duplicate full-screen backdrop is hidden and its document canvas stays transparent. Its own hero, cards, buttons, chapter-map surfaces, gameplay scenes, radial lighting, and other authored gradients remain in the child document. This prevents route switches from swapping between separate full-page background layers while keeping the existing gradients native CSS—not canvas/PNG rasterization or per-page selector patches.

The home hero keeps its gradient on a dedicated pseudo-element so content updates do not invalidate the hero's text and controls. GlobalModule remains responsible for discovering and maintaining that layer alongside all other authored gradient surfaces.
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

## Render-hosted Chromium browser through MCP

The backend's existing Playwright and `@sparticuz/chromium` installation runs the browser directly on the `story-rewrite-backend` Render service. The MCP server controls that local browser runtime; it does not create Browserbase sessions or call an external browser provider.

Browser sessions are started only when `browser_start_session` is called. The MCP browser tools are:

- `browser_start_session` — start an isolated Render-hosted Chromium session and return its `sessionId`
- `browser_list_sessions` — recover active session IDs and inspect their current page/idle state without starting another browser
- `browser_navigate` — navigate to an approved Story Rewrite HTTPS page
- `browser_login_test_account` — explicitly sign in using `CHROMIUM_TEST_USERNAME` and `CHROMIUM_TEST_PASSWORD` stored on Render; confirms success from the persistent shell authenticated in-memory session state, not from whether an old auth iframe remains mounted; credentials are never returned to the MCP client
- `browser_click`, `browser_fill`, and `browser_press` — manually interact with page elements by CSS selector from ChatGPT
- `browser_observe` and `browser_extract` — inspect visible page content and read selected elements
- `browser_screenshot` — view the current browser viewport as an image in ChatGPT
- `browser_close_session` — close the browser session and release its resources

Navigation is restricted to `storyrewritegame.com`, `www.storyrewritegame.com`, and `story-rewrite-iota.vercel.app` over HTTPS. The server permits at most two active sessions per instance. Sessions expire after 20 minutes idle or two hours total; a Render restart clears active in-memory browser sessions. Closed pages and contexts are now pruned automatically, and `browser_list_sessions` exposes current session IDs so an existing session can be reused or explicitly closed instead of filling both slots with unreachable sessions. Browser launch is on demand: no browser test or browser session is started during server startup. The Render browser is headless, so it does not open a desktop window on the user's computer. MCP clients should use this exact sign-in sequence: call `browser_start_session`, immediately call `browser_login_test_account` with its returned `sessionId` (it navigates to the account page and signs in automatically; no separate `browser_navigate` call is needed), then call `browser_observe` and `browser_screenshot` with the same `sessionId` to inspect the authenticated game page. Use `browser_navigate`, `browser_click`, `browser_fill`, and `browser_press` for later page navigation or interaction; a separate live mouse-and-keyboard viewer would require an additional remote-view interface.

## Remote Chromium MCP endpoint

The Render backend exposes the MCP Streamable HTTP endpoint:

```text
https://story-rewrite-backend.onrender.com/mcp
```

ChatGPT connects to that URL using OAuth 2.1 authorization with PKCE. The authorization server publishes:

- `/.well-known/oauth-protected-resource`
- `/.well-known/oauth-authorization-server`
- `/oauth/register`, `/oauth/authorize`, `/oauth/token`, and `/oauth/revoke`

Set `STORY_REWRITE_MCP_TOKEN` to a high-entropy private access key in Render. It is used only on the same-origin authorization consent page (and for direct MCP Inspector testing); ChatGPT receives time-limited OAuth bearer tokens. The access key is never committed to the repository. OAuth client registrations, authorization codes, access-token hashes, and refresh-token hashes are stored in PostgreSQL. Access tokens expire after one hour and rotating refresh tokens have a 30-day lifetime.

The authorization screen requires the private access key and explicit consent. OAuth uses authorization-code flow, S256 PKCE, exact ChatGPT callback URL allowlisting, resource/audience checks, rotating refresh tokens, and revocation. Tools advertise `chromium:run` for browser control and diagnostic runs, and `chromium:read` for page inspection and diagnostic results.

The existing `run_chromium_test` family remains a separate, explicitly invoked diagnostic runner. It uses the same Render-installed Chromium binary to run the fixed `npm run test:browser:chromium` script and collect a report and screenshots. It is not a persistent browser session and is never triggered automatically at startup.

Run MCP endpoint and browser-tool validation with:

```bash
npm run test:mcp:protocol
```

To connect in ChatGPT, add a custom MCP server using the endpoint URL above and choose OAuth authentication. Complete the Story Rewrite authorization page with the private MCP access key and approve the requested permissions. Workspace and account settings determine whether custom MCP servers can be added.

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
