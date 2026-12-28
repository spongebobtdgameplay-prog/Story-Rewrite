"use strict";

// Narrow bridge to Browserbase's hosted MCP server.
// Browserbase credentials stay on Render; the MCP client never receives the API key.
// Sessions are created only when browserbase_start_session is explicitly called.

const CURRENT_PROTOCOL = "2026-07-28";
const UPSTREAM_ENDPOINT = "https://mcp.browserbase.com/mcp";
const MAX_UPSTREAM_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_STARTS_PER_HOUR = 4;
const START_COOLDOWN_MS = 30000;
const StartTimes = [];
let LastStartAt = 0;

const DEFAULT_ALLOWED_ORIGINS = [
    "https://storyrewritegame.com",
    "https://www.storyrewritegame.com",
    "https://story-rewrite-iota.vercel.app"
];

const TOOL_MAP = Object.freeze({
    browserbase_start_session: { remoteName: "start", scope: "chromium:run" },
    browserbase_navigate: { remoteName: "navigate", scope: "chromium:run" },
    browserbase_act: { remoteName: "act", scope: "chromium:run" },
    browserbase_observe: { remoteName: "observe", scope: "chromium:read" },
    browserbase_extract: { remoteName: "extract", scope: "chromium:read" },
    browserbase_end_session: { remoteName: "end", scope: "chromium:run" }
});

function IsTool(Name) {
    return Object.prototype.hasOwnProperty.call(TOOL_MAP, Name);
}

function RequiredScope(Name) {
    return TOOL_MAP[Name]?.scope || "";
}

function ToolDefinitions() {
    const ReadAuth = { securitySchemes: [{ type: "oauth2", scopes: ["chromium:read"] }] };
    const RunAuth = { securitySchemes: [{ type: "oauth2", scopes: ["chromium:run"] }] };
    return [
        {
            name: "browserbase_start_session",
            title: "Start Browserbase cloud browser",
            description: "Creates one Browserbase cloud Chromium session on demand. This consumes Browserbase browser time, so call it only after the user explicitly asks to use the Browserbase browser. Returns a sessionId; pass that exact ID to every subsequent Browserbase tool call, then close it with browserbase_end_session.",
            inputSchema: { type: "object", properties: {}, additionalProperties: false },
            _meta: RunAuth
        },
        {
            name: "browserbase_navigate",
            title: "Navigate the Story Rewrite Browserbase browser",
            description: "Navigates the Browserbase session to an HTTPS Story Rewrite page. Only storyrewritegame.com, www.storyrewritegame.com, and story-rewrite-iota.vercel.app are allowed. Supply the sessionId returned by browserbase_start_session.",
            inputSchema: {
                type: "object",
                properties: {
                    url: { type: "string", minLength: 1, maxLength: 2048 },
                    sessionId: { type: "string", minLength: 8, maxLength: 200 }
                },
                required: ["url", "sessionId"],
                additionalProperties: false
            },
            _meta: RunAuth
        },
        {
            name: "browserbase_act",
            title: "Interact with the Story Rewrite browser page",
            description: "Performs an explicit UI action on the current Story Rewrite page using natural language, such as clicking a named menu item or entering text in a page field. Use only for actions the user requested. Supply the sessionId returned by browserbase_start_session.",
            inputSchema: {
                type: "object",
                properties: {
                    action: { type: "string", minLength: 1, maxLength: 1000 },
                    sessionId: { type: "string", minLength: 8, maxLength: 200 }
                },
                required: ["action", "sessionId"],
                additionalProperties: false
            },
            _meta: RunAuth
        },
        {
            name: "browserbase_observe",
            title: "Observe the Story Rewrite browser page",
            description: "Inspects the current Story Rewrite page and identifies visible or actionable elements. Supply the sessionId returned by browserbase_start_session.",
            inputSchema: {
                type: "object",
                properties: {
                    instruction: { type: "string", minLength: 1, maxLength: 1000 },
                    sessionId: { type: "string", minLength: 8, maxLength: 200 }
                },
                required: ["instruction", "sessionId"],
                additionalProperties: false
            },
            _meta: ReadAuth,
            annotations: { readOnlyHint: true }
        },
        {
            name: "browserbase_extract",
            title: "Extract Story Rewrite page information",
            description: "Reads requested information from the current Story Rewrite page. Supply the sessionId returned by browserbase_start_session.",
            inputSchema: {
                type: "object",
                properties: {
                    instruction: { type: "string", maxLength: 1000 },
                    sessionId: { type: "string", minLength: 8, maxLength: 200 }
                },
                required: ["sessionId"],
                additionalProperties: false
            },
            _meta: ReadAuth,
            annotations: { readOnlyHint: true }
        },
        {
            name: "browserbase_end_session",
            title: "End Browserbase cloud browser session",
            description: "Closes the specified Browserbase session and releases its browser resources. Supply the sessionId returned by browserbase_start_session.",
            inputSchema: {
                type: "object",
                properties: {
                    sessionId: { type: "string", minLength: 8, maxLength: 200 }
                },
                required: ["sessionId"],
                additionalProperties: false
            },
            _meta: RunAuth
        }
    ];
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
            if (Parsed.protocol === "https:" && !Parsed.username && !Parsed.password) {
                Origins.add(Parsed.origin);
            }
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
            return {
                ok: false,
                error: "Navigation is restricted to the approved Story Rewrite HTTPS domains."
            };
        }
        return { ok: true, url: Parsed.toString() };
    } catch {
        return { ok: false, error: "The navigation URL is invalid." };
    }
}

function ValidSessionId(Value) {
    return typeof Value === "string"
        && Value.length >= 8
        && Value.length <= 200
        && /^[A-Za-z0-9._-]+$/.test(Value);
}

function ValidateArguments(Name, Value) {
    const Args = Value && typeof Value === "object" && !Array.isArray(Value) ? Value : {};
    const AllowedKeys = {
        browserbase_start_session: [],
        browserbase_navigate: ["url", "sessionId"],
        browserbase_act: ["action", "sessionId"],
        browserbase_observe: ["instruction", "sessionId"],
        browserbase_extract: ["instruction", "sessionId"],
        browserbase_end_session: ["sessionId"]
    }[Name];

    if (!AllowedKeys || Object.keys(Args).some(Key => !AllowedKeys.includes(Key))) {
        return { ok: false, error: "The Browserbase tool received unsupported arguments." };
    }
    if (Name !== "browserbase_start_session" && !ValidSessionId(Args.sessionId)) {
        return { ok: false, error: "A valid sessionId from browserbase_start_session is required." };
    }
    if (Name === "browserbase_navigate") {
        const Url = ValidateAllowedUrl(Args.url);
        if (!Url.ok) return Url;
        Args.url = Url.url;
    }
    if (Name === "browserbase_act") {
        if (typeof Args.action !== "string" || !Args.action.trim() || Args.action.length > 1000) {
            return { ok: false, error: "A non-empty browser action of at most 1000 characters is required." };
        }
    }
    if (Name === "browserbase_observe") {
        if (typeof Args.instruction !== "string" || !Args.instruction.trim() || Args.instruction.length > 1000) {
            return { ok: false, error: "A non-empty observation instruction of at most 1000 characters is required." };
        }
    }
    if (Name === "browserbase_extract" && Args.instruction !== undefined) {
        if (typeof Args.instruction !== "string" || Args.instruction.length > 1000) {
            return { ok: false, error: "The extraction instruction must be at most 1000 characters." };
        }
    }
    return { ok: true, args: Args };
}

function SendToolError(Response, Status, Message, ErrorMessage, Origin = "") {
    const Value = { ok: false, error: ErrorMessage };
    const Body = {
        jsonrpc: "2.0",
        id: Message?.id ?? null,
        result: {
            content: [{ type: "text", text: JSON.stringify(Value, null, 2) }],
            structuredContent: Value,
            isError: true
        }
    };
    const Headers = {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"
    };
    if (Origin) {
        Headers["Access-Control-Allow-Origin"] = Origin;
        Headers["Vary"] = "Origin";
    }
    Response.writeHead(Status, Headers);
    Response.end(JSON.stringify(Body));
}

function AllowStart() {
    const Now = Date.now();
    while (StartTimes.length && Now - StartTimes[0] > 60 * 60 * 1000) StartTimes.shift();
    if (Now - LastStartAt < START_COOLDOWN_MS) {
        return { ok: false, error: "A Browserbase session was started recently. Wait before creating another session." };
    }
    if (StartTimes.length >= MAX_STARTS_PER_HOUR) {
        return { ok: false, error: "The Browserbase session start limit has been reached for this hour." };
    }
    LastStartAt = Now;
    StartTimes.push(Now);
    return { ok: true };
}

async function ProxyTool(Name, Message, Response, Origin = "") {
    const ConfiguredKey = String(process.env.BROWSERBASE_API_KEY || "").trim();
    if (!ConfiguredKey) {
        SendToolError(Response, 200, Message, "Browserbase is not configured on the server.", Origin);
        return;
    }

    const Validated = ValidateArguments(Name, Message?.params?.arguments);
    if (!Validated.ok) {
        SendToolError(Response, 200, Message, Validated.error, Origin);
        return;
    }
    if (Name === "browserbase_start_session") {
        const Start = AllowStart();
        if (!Start.ok) {
            SendToolError(Response, 200, Message, Start.error, Origin);
            return;
        }
    }

    const RemoteName = TOOL_MAP[Name].remoteName;
    const RemoteUrl = new URL(UPSTREAM_ENDPOINT);
    RemoteUrl.searchParams.set("browserbaseApiKey", ConfiguredKey);
    const Meta = Message?.params?._meta && typeof Message.params._meta === "object"
        ? Message.params._meta
        : {};
    const RemoteBody = {
        jsonrpc: "2.0",
        id: Message.id,
        method: "tools/call",
        params: {
            name: RemoteName,
            arguments: Validated.args,
            _meta: {
                ...Meta,
                "io.modelcontextprotocol/protocolVersion": CURRENT_PROTOCOL,
                "io.modelcontextprotocol/clientInfo": {
                    name: "story-rewrite-browserbase-bridge",
                    version: "1.0.0"
                },
                "io.modelcontextprotocol/clientCapabilities": {}
            }
        }
    };

    try {
        const Upstream = await fetch(RemoteUrl.toString(), {
            method: "POST",
            headers: {
                "Accept": "application/json, text/event-stream",
                "Content-Type": "application/json",
                "MCP-Protocol-Version": CURRENT_PROTOCOL,
                "Mcp-Method": "tools/call",
                "Mcp-Name": RemoteName
            },
            body: JSON.stringify(RemoteBody),
            redirect: "error",
            signal: AbortSignal.timeout(90000)
        });

        const ContentType = String(Upstream.headers.get("content-type") || "").toLowerCase();
        const Payload = await Upstream.text();
        if (Buffer.byteLength(Payload, "utf8") > MAX_UPSTREAM_RESPONSE_BYTES) {
            SendToolError(Response, 502, Message, "Browserbase returned a response that exceeded the configured size limit.", Origin);
            return;
        }
        if (!Upstream.ok) {
            const ErrorMessage = Upstream.status === 402
                ? "Browserbase rejected the request with HTTP 402. Its current plan or browser-minute allowance may prevent a session from starting."
                : Upstream.status === 401 || Upstream.status === 403
                    ? "Browserbase rejected the configured server credentials."
                    : Upstream.status === 429
                        ? "Browserbase rate-limited the request."
                        : "Browserbase MCP returned HTTP " + Upstream.status + ".";
            SendToolError(Response, 200, Message, ErrorMessage, Origin);
            return;
        }

        if (ContentType.includes("text/event-stream")) {
            const Headers = {
                "Content-Type": "text/event-stream; charset=utf-8",
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff"
            };
            if (Origin) {
                Headers["Access-Control-Allow-Origin"] = Origin;
                Headers["Vary"] = "Origin";
            }
            Response.writeHead(200, Headers);
            Response.end(Payload);
            return;
        }

        if (!ContentType.includes("application/json")) {
            SendToolError(Response, 502, Message, "Browserbase returned an unsupported MCP response type.", Origin);
            return;
        }

        let Parsed;
        try { Parsed = JSON.parse(Payload); }
        catch {
            SendToolError(Response, 502, Message, "Browserbase returned invalid JSON-RPC content.", Origin);
            return;
        }
        if (!Parsed || Parsed.jsonrpc !== "2.0" || String(Parsed.id) !== String(Message.id)) {
            SendToolError(Response, 502, Message, "Browserbase returned a mismatched MCP response.", Origin);
            return;
        }

        const Headers = {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff"
        };
        if (Origin) {
            Headers["Access-Control-Allow-Origin"] = Origin;
            Headers["Vary"] = "Origin";
        }
        Response.writeHead(200, Headers);
        Response.end(JSON.stringify(Parsed));
    } catch (Error) {
        const IsTimeout = Error?.name === "TimeoutError" || Error?.name === "AbortError";
        SendToolError(
            Response,
            502,
            Message,
            IsTimeout
                ? "Browserbase MCP did not respond before the request timeout."
                : "The Browserbase MCP service could not be reached.",
            Origin
        );
    }
}

module.exports = { IsTool, RequiredScope, ToolDefinitions, ProxyTool };
