"use strict";

// On-demand browser sessions running directly on the Story Rewrite Render instance.
// Chromium is launched lazily from the existing @sparticuz/chromium + Playwright install.
// No external browser provider, remote browser API, shell command, or startup test is used.

const crypto = require("node:crypto");
const { chromium: PlaywrightChromium } = require("playwright-core");
const ChromiumBinaryModule = require("@sparticuz/chromium");
const ChromiumBinary = ChromiumBinaryModule.default || ChromiumBinaryModule;

const Sessions = new Map();
const StartTimes = [];
const MAX_SESSIONS = 2;
const MAX_STARTS_PER_HOUR = 12;
const START_COOLDOWN_MS = 10000;
const IDLE_TIMEOUT_MS = 20 * 60 * 1000;
const MAX_SESSION_AGE_MS = 2 * 60 * 60 * 1000;
const MAX_SCREENSHOT_BYTES = 1024 * 1024;

let Browser = null;
let BrowserPromise = null;
let StartingSession = false;
let LastStartAt = 0;

const DEFAULT_ALLOWED_ORIGINS = [
    "https://storyrewritegame.com",
    "https://www.storyrewritegame.com",
    "https://story-rewrite-iota.vercel.app"
];

const TOOL_SCOPES = Object.freeze({
    browser_start_session: "chromium:run",
    browser_list_sessions: "chromium:read",
    browser_navigate: "chromium:run",
    browser_login_test_account: "chromium:run",
    browser_click: "chromium:run",
    browser_fill: "chromium:run",
    browser_press: "chromium:run",
    browser_close_session: "chromium:run",
    browser_observe: "chromium:read",
    browser_extract: "chromium:read",
    browser_screenshot: "chromium:read"
});

function IsTool(Name) {
    return Object.prototype.hasOwnProperty.call(TOOL_SCOPES, Name);
}

function RequiredScope(Name) {
    return TOOL_SCOPES[Name] || "";
}

function ToolDefinitions() {
    const ReadAuth = { securitySchemes: [{ type: "oauth2", scopes: ["chromium:read"] }] };
    const RunAuth = { securitySchemes: [{ type: "oauth2", scopes: ["chromium:run"] }] };
    return [
        {
            name: "browser_start_session",
            title: "Start Render-hosted Chromium browser",
            description: "Starts an isolated headless Chromium browser session on the Story Rewrite Render server. This is the server's own installed Chromium runtime, not Browserbase. IMPORTANT: this only starts Chromium; immediately call browser_login_test_account with the returned sessionId to open Story Rewrite and sign in. Do not launch a separate local/browser UI. This browser is headless on Render, not visible on the user's desktop.",
            inputSchema: { type: "object", properties: {}, additionalProperties: false },
            _meta: RunAuth
        },
        {
            name: "browser_list_sessions",
            title: "List active Render-hosted Chromium sessions",
            description: "Lists active browser sessions with their session IDs, current Story Rewrite page, and idle/age metadata. Expired or closed pages are removed before listing.",
            inputSchema: { type: "object", properties: {}, additionalProperties: false },
            _meta: ReadAuth,
            annotations: { readOnlyHint: true }
        },
        {
            name: "browser_navigate",
            title: "Navigate Render-hosted Chromium",
            description: "Optionally navigates an existing session to another HTTPS Story Rewrite page. For the normal test-account sign-in flow, call browser_login_test_account directly after browser_start_session instead; it handles the account-page navigation automatically.",
            inputSchema: {
                type: "object",
                properties: {
                    url: { type: "string", minLength: 1, maxLength: 2048 },
                    sessionId: { type: "string", minLength: 8, maxLength: 100 }
                },
                required: ["url", "sessionId"],
                additionalProperties: false
            },
            _meta: RunAuth
        },
        {
            name: "browser_login_test_account",
            title: "Sign in with the configured Chromium test account",
            description: "Call this immediately after browser_start_session, passing its sessionId. It automatically navigates to Story Rewrite's account page and signs in using CHROMIUM_TEST_USERNAME and CHROMIUM_TEST_PASSWORD stored on Render; browser_navigate is not needed first. Credentials remain on Render and are never returned to the MCP client. When status is logged_in, use browser_observe and browser_screenshot with the same sessionId to inspect the authenticated game page.",
            inputSchema: {
                type: "object",
                properties: { sessionId: { type: "string", minLength: 8, maxLength: 100 } },
                required: ["sessionId"],
                additionalProperties: false
            },
            _meta: RunAuth
        },
        {
            name: "browser_click",
            title: "Click an element in Render-hosted Chromium",
            description: "Clicks the first element matching a CSS selector in the current page. Supply the sessionId from browser_start_session.",
            inputSchema: {
                type: "object",
                properties: {
                    selector: { type: "string", minLength: 1, maxLength: 400 },
                    sessionId: { type: "string", minLength: 8, maxLength: 100 }
                },
                required: ["selector", "sessionId"],
                additionalProperties: false
            },
            _meta: RunAuth
        },
        {
            name: "browser_fill",
            title: "Fill a field in Render-hosted Chromium",
            description: "Fills the first element matching a CSS selector. The supplied value is not echoed in the tool result. Supply the sessionId from browser_start_session.",
            inputSchema: {
                type: "object",
                properties: {
                    selector: { type: "string", minLength: 1, maxLength: 400 },
                    value: { type: "string", maxLength: 4000 },
                    sessionId: { type: "string", minLength: 8, maxLength: 100 }
                },
                required: ["selector", "value", "sessionId"],
                additionalProperties: false
            },
            _meta: RunAuth
        },
        {
            name: "browser_press",
            title: "Press a key in Render-hosted Chromium",
            description: "Presses a keyboard key in the element matching a CSS selector, such as Enter, Tab, Escape, or Control+A. Supply the sessionId from browser_start_session.",
            inputSchema: {
                type: "object",
                properties: {
                    selector: { type: "string", minLength: 1, maxLength: 400 },
                    key: { type: "string", minLength: 1, maxLength: 32 },
                    sessionId: { type: "string", minLength: 8, maxLength: 100 }
                },
                required: ["selector", "key", "sessionId"],
                additionalProperties: false
            },
            _meta: RunAuth
        },
        {
            name: "browser_observe",
            title: "Inspect the Render-hosted browser page",
            description: "Returns the current page URL and title, visible page text, and visible interactive elements. Input values and cookies are not included. Supply the sessionId from browser_start_session.",
            inputSchema: {
                type: "object",
                properties: { sessionId: { type: "string", minLength: 8, maxLength: 100 } },
                required: ["sessionId"],
                additionalProperties: false
            },
            _meta: ReadAuth,
            annotations: { readOnlyHint: true }
        },
        {
            name: "browser_extract",
            title: "Extract content from the Render-hosted browser page",
            description: "Reads text or one named attribute from elements matching a CSS selector. With no selector it reads the page body. Password and hidden input values are never returned. Supply the sessionId from browser_start_session.",
            inputSchema: {
                type: "object",
                properties: {
                    selector: { type: "string", maxLength: 400 },
                    attribute: { type: "string", maxLength: 80 },
                    sessionId: { type: "string", minLength: 8, maxLength: 100 }
                },
                required: ["sessionId"],
                additionalProperties: false
            },
            _meta: ReadAuth,
            annotations: { readOnlyHint: true }
        },
        {
            name: "browser_screenshot",
            title: "Capture the Render-hosted browser page",
            description: "Returns a JPEG screenshot of the current browser viewport as MCP image content. Supply the sessionId from browser_start_session.",
            inputSchema: {
                type: "object",
                properties: { sessionId: { type: "string", minLength: 8, maxLength: 100 } },
                required: ["sessionId"],
                additionalProperties: false
            },
            _meta: ReadAuth,
            annotations: { readOnlyHint: true }
        },
        {
            name: "browser_close_session",
            title: "Close the Render-hosted Chromium browser",
            description: "Closes the browser session and releases its Chromium context. Sessions also expire after 20 minutes idle or two hours total. Supply the sessionId from browser_start_session.",
            inputSchema: {
                type: "object",
                properties: { sessionId: { type: "string", minLength: 8, maxLength: 100 } },
                required: ["sessionId"],
                additionalProperties: false
            },
            _meta: RunAuth
        }
    ];
}

function TextToolResult(Value, IsError = false, Images = []) {
    return {
        content: [
            { type: "text", text: JSON.stringify(Value, null, 2) },
            ...Images
        ],
        structuredContent: Value,
        isError: IsError
    };
}

function SafeError(ErrorValue) {
    return String(ErrorValue?.message || ErrorValue || "Browser operation failed.")
        .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [redacted]")
        .replace(/(password|token|authorization|cookie|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]")
        .slice(0, 500);
}

function SafeUrl(Value) {
    try {
        const Parsed = new URL(String(Value));
        return Parsed.origin + Parsed.pathname;
    } catch {
        return "";
    }
}

function GetAllowedOrigins() {
    const Configured = String(process.env.STORY_REWRITE_BROWSER_ALLOWED_ORIGINS || "").trim();
    const Values = Configured
        ? Configured.split(",").map(Value => Value.trim()).filter(Boolean)
        : DEFAULT_ALLOWED_ORIGINS;
    const Origins = new Set();
    for (const Value of Values) {
        try {
            const Parsed = new URL(Value);
            if (
                Parsed.protocol === "https:"
                && !Parsed.username
                && !Parsed.password
                && !Parsed.port
            ) Origins.add(Parsed.origin);
        } catch {}
    }
    return Origins;
}

function ValidateAllowedUrl(Value) {
    if (typeof Value !== "string" || !Value.trim() || Value.length > 2048) {
        return { ok: false, error: "A valid absolute Story Rewrite URL is required." };
    }
    try {
        const Parsed = new URL(Value);
        if (
            Parsed.protocol !== "https:"
            || Parsed.username
            || Parsed.password
            || Parsed.port
            || !GetAllowedOrigins().has(Parsed.origin)
        ) {
            return { ok: false, error: "Navigation is restricted to the approved Story Rewrite HTTPS domains." };
        }
        return { ok: true, url: Parsed.toString() };
    } catch {
        return { ok: false, error: "The navigation URL is invalid." };
    }
}

function HasOnlyKeys(Args, Allowed) {
    return Object.keys(Args).every(Key => Allowed.includes(Key));
}

async function EnsureBrowser() {
    if (Browser?.isConnected?.()) return Browser;
    if (BrowserPromise) return BrowserPromise;

    BrowserPromise = (async () => {
        const ExecutablePath = await ChromiumBinary.executablePath();
        const Instance = await PlaywrightChromium.launch({
            headless: true,
            executablePath: ExecutablePath,
            args: ChromiumBinary.args,
            timeout: 30000
        });
        Browser = Instance;
        Instance.on("disconnected", () => {
            if (Browser === Instance) Browser = null;
            Sessions.clear();
        });
        return Instance;
    })();

    try {
        return await BrowserPromise;
    } finally {
        BrowserPromise = null;
    }
}

async function CloseSession(SessionId) {
    const Session = Sessions.get(SessionId);
    if (!Session) return false;
    Sessions.delete(SessionId);
    await Session.context.close().catch(() => {});
    if (Sessions.size === 0 && Browser?.isConnected?.()) {
        const Existing = Browser;
        Browser = null;
        await Existing.close().catch(() => {});
    }
    return true;
}

async function PruneExpiredSessions() {
    const Now = Date.now();
    const Expired = [];
    const BrowserIsConnected = Boolean(Browser?.isConnected?.());

    for (const [SessionId, Session] of Sessions) {
        let PageIsUsable = false;
        try {
            PageIsUsable = BrowserIsConnected
                && !Session.page.isClosed()
                && Session.context.pages().includes(Session.page);
        } catch {
            PageIsUsable = false;
        }

        if (
            !PageIsUsable
            || Now - Session.lastUsedAt > IDLE_TIMEOUT_MS
            || Now - Session.createdAtMs > MAX_SESSION_AGE_MS
        ) Expired.push(SessionId);
    }

    for (const SessionId of Expired) await CloseSession(SessionId);
}

async function ListSessions() {
    await PruneExpiredSessions();
    const Now = Date.now();
    const Items = [];

    for (const Session of Sessions.values()) {
        let Url = "";
        let Title = "";
        try {
            Url = SafeUrl(Session.page.url());
            Title = String(await Session.page.title().catch(() => "")).slice(0, 160);
        } catch {}

        Items.push({
            sessionId: Session.sessionId,
            createdAt: Session.createdAt,
            lastUsedAt: new Date(Session.lastUsedAt).toISOString(),
            idleMs: Math.max(0, Now - Session.lastUsedAt),
            ageMs: Math.max(0, Now - Session.createdAtMs),
            url: Url,
            title: Title
        });
    }

    return {
        ok: true,
        activeCount: Items.length,
        maxSessions: MAX_SESSIONS,
        sessions: Items
    };
}

async function GetSession(SessionId) {
    if (typeof SessionId !== "string" || !/^[A-Fa-f0-9-]{36}$/.test(SessionId)) {
        return { ok: false, error: "A valid sessionId from browser_start_session is required." };
    }
    await PruneExpiredSessions();
    const Session = Sessions.get(SessionId);
    if (!Session) return { ok: false, error: "Browser session not found or expired. Start a new session." };
    Session.lastUsedAt = Date.now();
    return { ok: true, session: Session };
}

async function StartSession() {
    await PruneExpiredSessions();

    if (Sessions.size >= MAX_SESSIONS) {
        const Existing = await ListSessions();
        return {
            ok: false,
            code: "session_limit_reached",
            error: "The Render browser session limit has been reached.",
            activeSessions: Existing.sessions,
            maxSessions: MAX_SESSIONS,
            nextStep: "Reuse one of the listed sessionIds or close an unused session with browser_close_session."
        };
    }

    if (StartingSession) {
        return { ok: false, code: "session_start_in_progress", error: "A browser session is already starting. Reuse that request instead of starting another." };
    }

    const BeforeStart = Date.now();
    while (StartTimes.length && BeforeStart - StartTimes[0] > 60 * 60 * 1000) StartTimes.shift();
    if (BeforeStart - LastStartAt < START_COOLDOWN_MS) {
        return {
            ok: false,
            code: "start_cooldown",
            error: "A browser session was started recently.",
            retryAfterMs: START_COOLDOWN_MS - (BeforeStart - LastStartAt)
        };
    }
    if (StartTimes.length >= MAX_STARTS_PER_HOUR) {
        return {
            ok: false,
            code: "hourly_start_limit",
            error: "The browser session start limit has been reached for this hour.",
            retryAfterMs: 60 * 60 * 1000 - (BeforeStart - StartTimes[0])
        };
    }

    StartingSession = true;
    let Context = null;

    try {
        const Instance = await EnsureBrowser();
        Context = await Instance.newContext({
            viewport: { width: 1280, height: 820 },
            deviceScaleFactor: 1,
            colorScheme: "dark"
        });
        const Page = await Context.newPage();
        Page.setDefaultTimeout(12000);
        await Context.route("**/*", async Route => {
            const Request = Route.request();
            if (Request.isNavigationRequest()) {
                const Destination = ValidateAllowedUrl(Request.url());
                if (!Destination.ok) {
                    await Route.abort("blockedbyclient").catch(() => {});
                    return;
                }
            }
            await Route.continue().catch(() => {});
        });

        const StartedAt = Date.now();
        const SessionId = crypto.randomUUID();
        const Session = {
            sessionId: SessionId,
            context: Context,
            page: Page,
            createdAt: new Date(StartedAt).toISOString(),
            createdAtMs: StartedAt,
            lastUsedAt: StartedAt
        };
        Sessions.set(SessionId, Session);

        // Count only successful session creation against cooldown/hourly limits.
        LastStartAt = StartedAt;
        StartTimes.push(StartedAt);

        return {
            ok: true,
            sessionId: SessionId,
            browser: "Render-hosted Chromium",
            host: "story-rewrite-backend.onrender.com",
            createdAt: Session.createdAt,
            expiresAfterIdleMinutes: IDLE_TIMEOUT_MS / 60000,
            maximumLifetimeMinutes: MAX_SESSION_AGE_MS / 60000
        };
    } catch (ErrorValue) {
        if (Context) await Context.close().catch(() => {});
        return { ok: false, code: "browser_launch_failed", error: "Could not start Chromium on the Render server: " + SafeError(ErrorValue) };
    } finally {
        StartingSession = false;
    }
}

function IsAuthenticatedShellState(State) {
    return State?.authenticated === true;
}

async function ReadAuthenticatedShellState(Page) {
    try {
        return await Page.evaluate(() => ({
            authenticated: window.StoryAuthMemory?.isAuthenticated?.() === true,
            route: String(window.StoryShell?.GetCurrentRoute?.() || ""),
            title: String(document.title || "")
        }));
    } catch {
        return { authenticated: false, route: "", title: "" };
    }
}

async function LoginTestAccount(Session) {
    const Username = String(process.env.CHROMIUM_TEST_USERNAME || "").trim();
    const Password = String(process.env.CHROMIUM_TEST_PASSWORD || "");
    if (!Username || !Password) {
        return { ok: false, error: "CHROMIUM_TEST_USERNAME and CHROMIUM_TEST_PASSWORD must be set on the Render server." };
    }

    const Page = Session.page;
    const AuthUrl = "https://www.storyrewritegame.com/index.html#auth.html";
    await Page.goto(AuthUrl, { waitUntil: "domcontentloaded", timeout: 45000 });

    const StartedAt = Date.now();
    let AuthFrame = null;
    while (Date.now() - StartedAt < 25000) {
        AuthFrame = Page.frames().find(Frame => {
            try {
                return new URL(Frame.url()).pathname.split("/").pop().toLowerCase() === "auth.html";
            } catch {
                return false;
            }
        }) || null;
        if (AuthFrame) break;
        await Page.waitForTimeout(250);
    }
    if (!AuthFrame) return { ok: false, error: "The Story Rewrite account page did not load." };

    await AuthFrame.locator("#LoginTab").click();
    await AuthFrame.locator("#UsernameInput").fill(Username);
    await AuthFrame.locator("#PasswordInput").fill(Password);
    await AuthFrame.locator("#AccountSubmit").click();

    // The persistent shell owns the authoritative in-memory auth state. A
    // child auth iframe can remain mounted after its parent has navigated to
    // the authenticated game, so iframe presence is not a failure signal.
    const LoginDeadline = Date.now() + 30000;
    let ShellState = await ReadAuthenticatedShellState(Page);
    while (!IsAuthenticatedShellState(ShellState) && Date.now() < LoginDeadline) {
        await Page.waitForTimeout(300);
        ShellState = await ReadAuthenticatedShellState(Page);
    }

    if (IsAuthenticatedShellState(ShellState)) {
        return {
            ok: true,
            status: "logged_in",
            authenticated: true,
            route: ShellState.route || null,
            currentUrl: SafeUrl(Page.url())
        };
    }

    const CurrentAuthFrame = Page.frames().find(Frame => {
        try { return new URL(Frame.url()).pathname.split("/").pop().toLowerCase() === "auth.html"; }
        catch { return false; }
    }) || AuthFrame;
    const Message = String(
        await CurrentAuthFrame.locator("#AccountStatus").innerText().catch(() => "") || ""
    ).replace(/\s+/g, " ").slice(0, 200);

    return {
        ok: false,
        status: "login_not_completed",
        authenticated: false,
        message: Message,
        currentUrl: SafeUrl(Page.url())
    };
}
async function CallTool(Name, Arguments) {
    const Args = Arguments && typeof Arguments === "object" && !Array.isArray(Arguments)
        ? Arguments
        : {};

    try {
        if (!IsTool(Name)) return TextToolResult({ ok: false, error: "Unknown Render browser tool." }, true);

        if (Name === "browser_list_sessions") {
            if (Object.keys(Args).length) return TextToolResult({ ok: false, error: "This tool does not accept arguments." }, true);
            return TextToolResult(await ListSessions());
        }

        if (Name === "browser_start_session") {
            if (Object.keys(Args).length) return TextToolResult({ ok: false, error: "This tool does not accept arguments." }, true);
            const Result = await StartSession();
            return TextToolResult(Result, !Result.ok);
        }

        if (Name === "browser_navigate") {
            if (!HasOnlyKeys(Args, ["url", "sessionId"]) || !Args.sessionId) {
                return TextToolResult({ ok: false, error: "url and sessionId are required." }, true);
            }
            const ValidatedUrl = ValidateAllowedUrl(Args.url);
            if (!ValidatedUrl.ok) return TextToolResult(ValidatedUrl, true);
            const Found = await GetSession(Args.sessionId);
            if (!Found.ok) return TextToolResult(Found, true);
            const Response = await Found.session.page.goto(ValidatedUrl.url, {
                waitUntil: "domcontentloaded",
                timeout: 45000
            });
            return TextToolResult({
                ok: true,
                url: SafeUrl(Found.session.page.url()),
                title: await Found.session.page.title(),
                status: Response?.status() ?? null
            });
        }

        if (Name === "browser_login_test_account") {
            if (!HasOnlyKeys(Args, ["sessionId"]) || !Args.sessionId) {
                return TextToolResult({ ok: false, error: "sessionId is required." }, true);
            }
            const Found = await GetSession(Args.sessionId);
            if (!Found.ok) return TextToolResult(Found, true);
            const Result = await LoginTestAccount(Found.session);
            return TextToolResult(Result, !Result.ok);
        }

        if (Name === "browser_click") {
            if (!HasOnlyKeys(Args, ["selector", "sessionId"]) || typeof Args.selector !== "string" || !Args.selector.trim() || Args.selector.length > 400) {
                return TextToolResult({ ok: false, error: "A CSS selector and sessionId are required." }, true);
            }
            const Found = await GetSession(Args.sessionId);
            if (!Found.ok) return TextToolResult(Found, true);
            await Found.session.page.locator(Args.selector).first().click({ timeout: 12000 });
            return TextToolResult({ ok: true, clicked: Args.selector, url: SafeUrl(Found.session.page.url()) });
        }

        if (Name === "browser_fill") {
            if (
                !HasOnlyKeys(Args, ["selector", "value", "sessionId"])
                || typeof Args.selector !== "string" || !Args.selector.trim() || Args.selector.length > 400
                || typeof Args.value !== "string" || Args.value.length > 4000
            ) return TextToolResult({ ok: false, error: "A CSS selector, value, and sessionId are required." }, true);
            const Found = await GetSession(Args.sessionId);
            if (!Found.ok) return TextToolResult(Found, true);
            await Found.session.page.locator(Args.selector).first().fill(Args.value, { timeout: 12000 });
            return TextToolResult({ ok: true, filled: Args.selector, valueReturned: false });
        }

        if (Name === "browser_press") {
            if (
                !HasOnlyKeys(Args, ["selector", "key", "sessionId"])
                || typeof Args.selector !== "string" || !Args.selector.trim() || Args.selector.length > 400
                || typeof Args.key !== "string" || !/^[A-Za-z0-9+_-]{1,32}$/.test(Args.key)
            ) return TextToolResult({ ok: false, error: "A CSS selector, supported key name, and sessionId are required." }, true);
            const Found = await GetSession(Args.sessionId);
            if (!Found.ok) return TextToolResult(Found, true);
            await Found.session.page.locator(Args.selector).first().press(Args.key, { timeout: 12000 });
            return TextToolResult({ ok: true, pressed: Args.key, selector: Args.selector });
        }

        if (Name === "browser_observe") {
            if (!HasOnlyKeys(Args, ["sessionId"]) || !Args.sessionId) {
                return TextToolResult({ ok: false, error: "sessionId is required." }, true);
            }
            const Found = await GetSession(Args.sessionId);
            if (!Found.ok) return TextToolResult(Found, true);
            const Page = Found.session.page;
            const Snapshot = await Page.evaluate(() => {
                const Visible = Element => {
                    const Style = getComputedStyle(Element);
                    const Rect = Element.getBoundingClientRect();
                    return Style.display !== "none" && Style.visibility !== "hidden" && Rect.width > 0 && Rect.height > 0;
                };
                const Elements = Array.from(document.querySelectorAll(
                    "a[href],button,input,textarea,select,[role='button'],[role='link']"
                )).filter(Visible).slice(0, 80).map(Element => {
                    const Value = {
                        tag: Element.tagName.toLowerCase(),
                        role: Element.getAttribute("role") || "",
                        text: String(
                            Element.innerText
                            || Element.getAttribute("aria-label")
                            || Element.getAttribute("title")
                            || Element.getAttribute("placeholder")
                            || ""
                        ).replace(/\s+/g, " ").trim().slice(0, 180),
                        name: Element.getAttribute("name") || "",
                        type: Element.getAttribute("type") || "",
                        placeholder: Element.getAttribute("placeholder") || "",
                        disabled: Boolean(Element.disabled)
                    };
                    if (Element.tagName === "A") {
                        try {
                            const Link = new URL(Element.href);
                            Value.href = Link.origin + Link.pathname;
                        } catch {}
                    }
                    return Value;
                });
                return {
                    text: String(document.body?.innerText || "").slice(0, 14000),
                    interactiveElements: Elements
                };
            });
            return TextToolResult({
                ok: true,
                url: SafeUrl(Page.url()),
                title: await Page.title(),
                ...Snapshot
            });
        }

        if (Name === "browser_extract") {
            if (
                !HasOnlyKeys(Args, ["selector", "attribute", "sessionId"])
                || (Args.selector !== undefined && (typeof Args.selector !== "string" || Args.selector.length > 400))
                || (Args.attribute !== undefined && (
                    typeof Args.attribute !== "string"
                    || !/^[A-Za-z_:][A-Za-z0-9_.:-]{0,79}$/.test(Args.attribute)
                ))
            ) return TextToolResult({ ok: false, error: "The CSS selector or attribute name is invalid." }, true);
            const Found = await GetSession(Args.sessionId);
            if (!Found.ok) return TextToolResult(Found, true);
            const Selector = String(Args.selector || "body");
            const Attribute = Args.attribute || "";
            const Values = await Found.session.page.locator(Selector).evaluateAll((Elements, Name) =>
                Elements.slice(0, 30).map(Element => {
                    if (Name) {
                        if (Name.toLowerCase() === "value" && (
                            Element.type === "password" || Element.type === "hidden"
                        )) return "[redacted]";
                        return String(Element.getAttribute(Name) || "").slice(0, 4000);
                    }
                    return String(Element.innerText || Element.textContent || "").trim().slice(0, 4000);
                }), Attribute);
            return TextToolResult({
                ok: true,
                url: SafeUrl(Found.session.page.url()),
                selector: Selector,
                attribute: Attribute || null,
                count: Values.length,
                values: Values
            });
        }

        if (Name === "browser_screenshot") {
            if (!HasOnlyKeys(Args, ["sessionId"]) || !Args.sessionId) {
                return TextToolResult({ ok: false, error: "sessionId is required." }, true);
            }
            const Found = await GetSession(Args.sessionId);
            if (!Found.ok) return TextToolResult(Found, true);
            let Screenshot = await Found.session.page.screenshot({
                type: "jpeg",
                quality: 70,
                fullPage: false,
                timeout: 15000
            });
            if (Screenshot.length > MAX_SCREENSHOT_BYTES) {
                Screenshot = await Found.session.page.screenshot({
                    type: "jpeg",
                    quality: 45,
                    fullPage: false,
                    timeout: 15000
                });
            }
            if (Screenshot.length > MAX_SCREENSHOT_BYTES) {
                return TextToolResult({ ok: false, error: "The browser screenshot exceeds the MCP image size limit." }, true);
            }
            return TextToolResult({
                ok: true,
                url: SafeUrl(Found.session.page.url()),
                mimeType: "image/jpeg",
                bytes: Screenshot.length
            }, false, [{
                type: "image",
                data: Screenshot.toString("base64"),
                mimeType: "image/jpeg"
            }]);
        }

        if (Name === "browser_close_session") {
            if (!HasOnlyKeys(Args, ["sessionId"]) || !Args.sessionId) {
                return TextToolResult({ ok: false, error: "sessionId is required." }, true);
            }
            const Closed = await CloseSession(Args.sessionId);
            return TextToolResult({
                ok: Closed,
                sessionId: Args.sessionId,
                message: Closed ? "Browser session closed." : "Browser session not found or already expired."
            }, !Closed);
        }

        return TextToolResult({ ok: false, error: "Unknown Render browser tool." }, true);
    } catch (ErrorValue) {
        return TextToolResult({ ok: false, error: SafeError(ErrorValue) }, true);
    }
}

async function CloseAllSessions() {
    for (const SessionId of [...Sessions.keys()]) await CloseSession(SessionId);
    if (Browser?.isConnected?.()) {
        const Existing = Browser;
        Browser = null;
        await Existing.close().catch(() => {});
    }
}

module.exports = {
    IsTool,
    RequiredScope,
    ToolDefinitions,
    CallTool,
    ValidateAllowedUrl,
    IsAuthenticatedShellState,
    CloseAllSessions
};
