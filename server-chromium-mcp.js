"use strict";

// Remote, stateless MCP endpoint for the existing self-hosted Chromium runner.
// This module accepts fixed diagnostic tools and allowlisted Browserbase page tools.
// It never accepts shell commands, executable paths, arbitrary navigation URLs, or caller env vars.

const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const path = require("node:path");
const OAuth = require("./server-chromium-oauth.js");
const BrowserbaseMcp = require("./server-browserbase-mcp.js");

const SERVER_INFO = Object.freeze({
    name: "story-rewrite-chromium",
    version: "1.0.0"
});
const CURRENT_PROTOCOL = "2026-07-28";
const LEGACY_PROTOCOLS = new Set(["2025-11-25", "2025-06-18", "2025-03-26"]);
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_RUNS = 8;
const MAX_LOG_LINES = 120;
const MAX_SCREENSHOTS = 6;
const MAX_SCREENSHOT_BYTES = 1024 * 1024;
const MAX_SCREENSHOTS_TOTAL = 6 * 1024 * 1024;
const RUN_TIMEOUT_MS = 190000;
const START_COOLDOWN_MS = 15000;
const MAX_STARTS_PER_HOUR = 12;

const Runs = new Map();
const StartTimes = [];
let ActiveRunId = null;
let LastStartAt = 0;

const DEFAULT_HOSTS = ["story-rewrite-backend.onrender.com"];
const DEFAULT_ORIGINS = [
    "https://chatgpt.com",
    "https://chat.openai.com",
    "https://platform.openai.com",
    "http://localhost:6274",
    "http://127.0.0.1:6274"
];

function GetConfiguredList(Name, Fallback) {
    const Raw = String(process.env[Name] || "").trim();
    if (!Raw) return Fallback;
    return Raw.split(",").map(Value => Value.trim()).filter(Boolean);
}

function GetHostName(Request) {
    try {
        return new URL("https://" + String(Request.headers.host || "")).hostname.toLowerCase();
    } catch {
        return "";
    }
}

function IsAllowedHost(Request) {
    const Host = GetHostName(Request);
    const Allowed = GetConfiguredList("STORY_REWRITE_MCP_ALLOWED_HOSTS", DEFAULT_HOSTS)
        .map(Value => Value.toLowerCase());
    if (Allowed.includes(Host)) return true;

    const IsProduction = String(process.env.NODE_ENV || "").toLowerCase() === "production";
    return !IsProduction && ["localhost", "127.0.0.1"].includes(Host);
}

function IsAllowedOrigin(Request) {
    const Origin = String(Request.headers.origin || "").trim();
    if (!Origin) return true;

    let Parsed;
    try {
        Parsed = new URL(Origin);
    } catch {
        return false;
    }
    if (Parsed.protocol !== "https:" && Parsed.protocol !== "http:") return false;

    const Allowed = GetConfiguredList("STORY_REWRITE_MCP_ORIGINS", DEFAULT_ORIGINS);
    return Allowed.some(Value => {
        try { return new URL(Value).origin === Parsed.origin; }
        catch { return false; }
    });
}

function SendJson(Response, Status, Body, Origin = "") {
    const Headers = {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"
    };
    if (Origin && IsAllowedOrigin({ headers: { origin: Origin } })) {
        Headers["Access-Control-Allow-Origin"] = Origin;
        Headers["Vary"] = "Origin";
    }
    Response.writeHead(Status, Headers);
    Response.end(JSON.stringify(Body));
}

function SendEmpty(Response, Status, Headers = {}) {
    Response.writeHead(Status, {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        ...Headers
    });
    Response.end();
}

function GetConfiguredToken() {
    return String(process.env.STORY_REWRITE_MCP_TOKEN || "").trim();
}

function GetBearerToken(Request) {
    const Authorization = String(Request.headers.authorization || "");
    return Authorization.startsWith("Bearer ") ? Authorization.slice(7).trim() : "";
}

function IsBootstrapToken(Token) {
    const Expected = GetConfiguredToken();
    const A = Buffer.from(Expected, "utf8");
    const B = Buffer.from(String(Token || ""), "utf8");
    return Boolean(Expected && A.length === B.length && A.length > 0 && crypto.timingSafeEqual(A, B));
}

async function GetPrincipal(Request) {
    const Token = GetBearerToken(Request);
    if (IsBootstrapToken(Token)) {
        return {
            subject: "story-rewrite-owner",
            scope: "chromium:read chromium:run",
            bootstrap: true
        };
    }
    return OAuth.ValidateAccessToken(Token);
}

async function ReadJsonBody(Request) {
    const Chunks = [];
    let TotalBytes = 0;

    for await (const Chunk of Request) {
        TotalBytes += Chunk.length;
        if (TotalBytes > MAX_BODY_BYTES) {
            const Error = new Error("MCP request body is too large.");
            Error.statusCode = 413;
            throw Error;
        }
        Chunks.push(Chunk);
    }

    try {
        return JSON.parse(Buffer.concat(Chunks).toString("utf8"));
    } catch {
        const Error = new Error("MCP request body must be valid JSON.");
        Error.statusCode = 400;
        throw Error;
    }
}

function SafeText(Value, Maximum = 500) {
    return String(Value || "")
        .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [redacted]")
        .replace(/(password|token|authorization|cookie|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]")
        .slice(0, Maximum);
}

function AddLog(Run, Label, Data) {
    const Entry = {
        at: new Date().toISOString(),
        label: SafeText(Label, 80),
        data: Data === undefined ? null : Data
    };
    Run.logs.push(Entry);
    if (Run.logs.length > MAX_LOG_LINES) Run.logs.splice(0, Run.logs.length - MAX_LOG_LINES);
}

function PublicRun(Run) {
    return {
        runId: Run.runId,
        state: Run.state,
        startedAt: Run.startedAt,
        finishedAt: Run.finishedAt,
        durationMs: Run.durationMs,
        exitCode: Run.exitCode,
        exitSignal: Run.exitSignal,
        timedOut: Run.timedOut,
        reportStatus: Run.report?.status || null,
        reportAvailable: Boolean(Run.report),
        screenshotCount: Run.screenshots.length,
        screenshots: Run.screenshots.map(Item => ({
            name: Item.name,
            mimeType: Item.mimeType,
            bytes: Item.bytes
        })),
        error: Run.error || null
    };
}

function PublicReport(Run) {
    return {
        ...PublicRun(Run),
        report: Run.report,
        logs: Run.logs.slice(-MAX_LOG_LINES),
        stderr: Run.stderr
    };
}

function PruneRuns() {
    const Ordered = [...Runs.values()].sort((A, B) =>
        String(B.startedAt).localeCompare(String(A.startedAt))
    );
    for (const Run of Ordered.slice(MAX_RUNS)) {
        if (Run.runId !== ActiveRunId) Runs.delete(Run.runId);
    }
}

function ParseRunnerLine(Run, Line) {
    const Prefix = "[CHROMIUM_TEST] ";
    if (!Line.startsWith(Prefix)) {
        if (Line.trim()) AddLog(Run, "OUTPUT", SafeText(Line, 300));
        return;
    }

    const Content = Line.slice(Prefix.length);
    const Space = Content.indexOf(" ");
    const Label = Space < 0 ? Content : Content.slice(0, Space);
    const RawData = Space < 0 ? "{}" : Content.slice(Space + 1);

    let Data;
    try { Data = JSON.parse(RawData); }
    catch {
        AddLog(Run, "UNPARSEABLE_" + Label, SafeText(RawData, 300));
        return;
    }

    if (Label === "SCREENSHOT") {
        const Name = SafeText(Data.name, 80);
        const MimeType = Data.mime === "image/jpeg" ? "image/jpeg" : "";
        const Base64 = typeof Data.data === "string" ? Data.data : "";
        const Bytes = Number(Data.bytes) || Math.floor(Base64.length * 0.75);
        const TotalStored = Run.screenshots.reduce((Sum, Item) => Sum + Item.bytes, 0);

        if (
            Name
            && MimeType
            && Base64
            && Base64.length <= Math.ceil(MAX_SCREENSHOT_BYTES * 4 / 3) + 8
            && Bytes <= MAX_SCREENSHOT_BYTES
            && TotalStored + Bytes <= MAX_SCREENSHOTS_TOTAL
        ) {
            const ExistingIndex = Run.screenshots.findIndex(Item => Item.name === Name);
            const Item = { name: Name, mimeType: MimeType, bytes: Bytes, data: Base64 };
            if (ExistingIndex >= 0) Run.screenshots[ExistingIndex] = Item;
            else if (Run.screenshots.length < MAX_SCREENSHOTS) Run.screenshots.push(Item);
        } else {
            AddLog(Run, "SCREENSHOT_NOT_STORED", {
                name: Name,
                bytes: Bytes,
                reason: "The configured screenshot retention limit was reached."
            });
        }
        return;
    }

    if (Label === "RESULT" && Data && typeof Data === "object") {
        Run.report = Data;
        AddLog(Run, "RESULT_RECEIVED", { status: SafeText(Data.status, 100) });
        return;
    }

    AddLog(Run, Label, Data);
}

function FinishRun(Run, Code, Signal) {
    if (Run.state !== "running") return;
    clearTimeout(Run.timeoutHandle);
    Run.exitCode = Number.isInteger(Code) ? Code : null;
    Run.exitSignal = Signal || null;
    Run.finishedAt = new Date().toISOString();
    Run.durationMs = Date.now() - Run.startedAtMs;
    Run.state = Run.exitCode === 0 && !Run.timedOut ? "completed" : "failed";
    if (!Run.report && !Run.error) {
        Run.error = Run.timedOut
            ? "The Chromium runner exceeded its maximum run time."
            : "The Chromium runner exited without producing a final report.";
    }
    AddLog(Run, "PROCESS_EXIT", {
        exitCode: Run.exitCode,
        signal: Run.exitSignal,
        state: Run.state
    });
    if (ActiveRunId === Run.runId) ActiveRunId = null;
    PruneRuns();
}

function StartChromiumRun() {
    const Now = Date.now();
    while (StartTimes.length && Now - StartTimes[0] > 60 * 60 * 1000) StartTimes.shift();

    if (ActiveRunId && Runs.get(ActiveRunId)?.state === "running") {
        return {
            ok: false,
            error: "A Chromium run is already active.",
            activeRunId: ActiveRunId
        };
    }
    if (Now - LastStartAt < START_COOLDOWN_MS) {
        return {
            ok: false,
            error: "Please wait before starting another Chromium run.",
            retryAfterMs: START_COOLDOWN_MS - (Now - LastStartAt)
        };
    }
    if (StartTimes.length >= MAX_STARTS_PER_HOUR) {
        return {
            ok: false,
            error: "The Chromium run limit has been reached for this hour.",
            retryAfterMs: 60 * 60 * 1000 - (Now - StartTimes[0])
        };
    }

    const RunId = crypto.randomUUID();
    const Run = {
        runId: RunId,
        state: "running",
        startedAt: new Date(Now).toISOString(),
        startedAtMs: Now,
        finishedAt: null,
        durationMs: null,
        exitCode: null,
        exitSignal: null,
        timedOut: false,
        report: null,
        logs: [],
        stderr: "",
        error: null,
        screenshots: [],
        child: null,
        stdoutBuffer: ""
    };

    const Child = spawn("npm", ["run", "test:browser:chromium"], {
        cwd: path.resolve(__dirname),
        env: { ...process.env, NPM_CONFIG_UPDATE_NOTIFIER: "false" },
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"]
    });
    Run.child = Child;
    Runs.set(RunId, Run);
    ActiveRunId = RunId;
    LastStartAt = Now;
    StartTimes.push(Now);
    PruneRuns();

    Child.stdout.setEncoding("utf8");
    Child.stdout.on("data", Chunk => {
        Run.stdoutBuffer += Chunk;
        if (Run.stdoutBuffer.length > 8 * 1024 * 1024 && !Run.stdoutBuffer.includes("\n")) {
            Run.stdoutBuffer = "";
            AddLog(Run, "OUTPUT_LIMIT", "An oversized runner output line was discarded.");
            return;
        }

        let BreakAt = Run.stdoutBuffer.indexOf("\n");
        while (BreakAt >= 0) {
            const Line = Run.stdoutBuffer.slice(0, BreakAt).replace(/\r$/, "");
            Run.stdoutBuffer = Run.stdoutBuffer.slice(BreakAt + 1);
            ParseRunnerLine(Run, Line);
            BreakAt = Run.stdoutBuffer.indexOf("\n");
        }
    });

    Child.stderr.setEncoding("utf8");
    Child.stderr.on("data", Chunk => {
        Run.stderr = SafeText((Run.stderr + Chunk).slice(-8000), 8000);
    });

    Child.on("error", Error => {
        Run.error = SafeText(Error.message, 300);
        AddLog(Run, "SPAWN_ERROR", Run.error);
        FinishRun(Run, 1, null);
    });

    Run.timeoutHandle = setTimeout(() => {
        if (Run.state !== "running") return;
        Run.timedOut = true;
        Run.error = "The Chromium runner exceeded its three-minute time limit.";
        AddLog(Run, "TIMEOUT", Run.error);
        Child.kill("SIGTERM");
    }, RUN_TIMEOUT_MS);
    Run.timeoutHandle.unref?.();

    Child.on("close", (Code, Signal) => {
        const Remainder = Run.stdoutBuffer.trim();
        if (Remainder) ParseRunnerLine(Run, Remainder);
        Run.stdoutBuffer = "";
        FinishRun(Run, Code, Signal);
    });

    AddLog(Run, "RUN_STARTED", {
        command: "npm run test:browser:chromium",
        execution: "fixed npm script; shell disabled"
    });

    return { ok: true, run: PublicRun(Run) };
}

function ToolDefinitions() {
    const ReadAuth = { securitySchemes: [{ type: "oauth2", scopes: ["chromium:read"] }] };
    const RunAuth = { securitySchemes: [{ type: "oauth2", scopes: ["chromium:run"] }] };
    return [
        {
            name: "run_chromium_test",
            title: "Run Story Rewrite Chromium test",
            description: "Use this to start the existing npm run test:browser:chromium script on the Render server. It uses self-hosted Chromium against the live Story Rewrite site. Returns immediately with a run ID; use the status and report tools to inspect it. Only one run can execute at a time.",
            inputSchema: { type: "object", properties: {}, additionalProperties: false },
            _meta: RunAuth
        },
        {
            name: "list_chromium_test_runs",
            title: "List Chromium test runs",
            description: "Lists the most recent Chromium test runs, including their run IDs and current states.",
            inputSchema: { type: "object", properties: {}, additionalProperties: false },
            _meta: ReadAuth,
            annotations: { readOnlyHint: true }
        },
        {
            name: "get_chromium_test_status",
            title: "Get Chromium test status",
            description: "Returns the state, exit code, result status, and screenshot names for one Chromium test run.",
            inputSchema: {
                type: "object",
                properties: { run_id: { type: "string", description: "Run ID returned by run_chromium_test." } },
                required: ["run_id"],
                additionalProperties: false
            },
            _meta: ReadAuth,
            annotations: { readOnlyHint: true }
        },
        {
            name: "get_chromium_test_report",
            title: "Get Chromium test report",
            description: "Returns the final browser report, collected console/page/network errors, visual trace metrics, runner logs, and screenshot metadata.",
            inputSchema: {
                type: "object",
                properties: { run_id: { type: "string", description: "Run ID returned by run_chromium_test." } },
                required: ["run_id"],
                additionalProperties: false
            },
            _meta: ReadAuth,
            annotations: { readOnlyHint: true }
        },
        {
            name: "get_chromium_test_screenshot",
            title: "Get Chromium test screenshot",
            description: "Returns a stored JPEG screenshot from a Chromium run as MCP image content. Omit screenshot_name to retrieve the most recent stored screenshot.",
            inputSchema: {
                type: "object",
                properties: {
                    run_id: { type: "string", description: "Run ID returned by run_chromium_test." },
                    screenshot_name: { type: "string", description: "Optional exact screenshot name from the run report." }
                },
                required: ["run_id"],
                additionalProperties: false
            },
            _meta: ReadAuth,
            annotations: { readOnlyHint: true }
        },
        ...BrowserbaseMcp.ToolDefinitions()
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

function FindRun(RunId) {
    return typeof RunId === "string" ? Runs.get(RunId) || null : null;
}

function CallTool(Name, Arguments) {
    const Args = Arguments && typeof Arguments === "object" && !Array.isArray(Arguments)
        ? Arguments
        : {};

    if (Name === "run_chromium_test") {
        if (Object.keys(Args).length) {
            return TextToolResult({ ok: false, error: "This tool does not accept arguments." }, true);
        }
        const Result = StartChromiumRun();
        return TextToolResult(Result, !Result.ok);
    }

    if (Name === "list_chromium_test_runs") {
        if (Object.keys(Args).length) {
            return TextToolResult({ ok: false, error: "This tool does not accept arguments." }, true);
        }
        const Items = [...Runs.values()]
            .sort((A, B) => String(B.startedAt).localeCompare(String(A.startedAt)))
            .map(PublicRun);
        return TextToolResult({ ok: true, runs: Items, activeRunId: ActiveRunId });
    }

    if (Name === "get_chromium_test_status") {
        const Run = FindRun(Args.run_id);
        if (!Run) return TextToolResult({ ok: false, error: "Run ID not found or expired." }, true);
        return TextToolResult({ ok: true, run: PublicRun(Run) });
    }

    if (Name === "get_chromium_test_report") {
        const Run = FindRun(Args.run_id);
        if (!Run) return TextToolResult({ ok: false, error: "Run ID not found or expired." }, true);
        if (Run.state === "running") {
            return TextToolResult({
                ok: true,
                ready: false,
                message: "The run is still active. Request its status again after it finishes.",
                run: PublicRun(Run)
            });
        }
        return TextToolResult({ ok: true, ready: true, ...PublicReport(Run) });
    }

    if (Name === "get_chromium_test_screenshot") {
        const Run = FindRun(Args.run_id);
        if (!Run) return TextToolResult({ ok: false, error: "Run ID not found or expired." }, true);
        const Screenshot = Args.screenshot_name
            ? Run.screenshots.find(Item => Item.name === Args.screenshot_name)
            : Run.screenshots[Run.screenshots.length - 1];
        if (!Screenshot) {
            return TextToolResult({
                ok: false,
                error: "Screenshot not found.",
                availableScreenshots: Run.screenshots.map(Item => ({
                    name: Item.name,
                    mimeType: Item.mimeType,
                    bytes: Item.bytes
                }))
            }, true);
        }
        const Metadata = {
            ok: true,
            runId: Run.runId,
            name: Screenshot.name,
            mimeType: Screenshot.mimeType,
            bytes: Screenshot.bytes
        };
        return TextToolResult(Metadata, false, [{
            type: "image",
            data: Screenshot.data,
            mimeType: Screenshot.mimeType
        }]);
    }

    return TextToolResult({ ok: false, error: "Unknown Chromium diagnostic tool." }, true);
}

function BuildLegacyInitialize(Params) {
    const Requested = String(Params?.protocolVersion || "");
    const ProtocolVersion = LEGACY_PROTOCOLS.has(Requested) ? Requested : "2025-11-25";
    return {
        protocolVersion: ProtocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: "Story Rewrite browser tools and Chromium diagnostics. Start a Browserbase session only when the user explicitly asks; Browserbase sessions consume browser time. Pass the returned sessionId to each Browserbase operation and close the session when finished. Browserbase navigation is restricted to approved Story Rewrite domains. The run_chromium_test tools use a separate self-hosted Chromium runner."
    };
}

function BuildToolListResult() {
    return {
        tools: ToolDefinitions(),
        _meta: {
            "io.modelcontextprotocol/serverInfo": SERVER_INFO
        }
    };
}

function BuildModernResult(Result) {
    if (!Result || typeof Result !== "object" || Array.isArray(Result)) return Result;
    return {
        ...Result,
        _meta: {
            ...(Result._meta || {}),
            "io.modelcontextprotocol/serverInfo": SERVER_INFO
        }
    };
}

async function ProcessRpc(Message, ProtocolVersion) {
    if (!Message || typeof Message !== "object" || Array.isArray(Message) || Message.jsonrpc !== "2.0") {
        return { status: 400, body: { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid JSON-RPC request." } } };
    }

    const Method = String(Message.method || "");
    const Id = Message.id;
    const HasId = Object.prototype.hasOwnProperty.call(Message, "id") && Id !== null;
    const Params = Message.params && typeof Message.params === "object" && !Array.isArray(Message.params)
        ? Message.params
        : {};

    if (ProtocolVersion === CURRENT_PROTOCOL) {
        const Meta = Params._meta && typeof Params._meta === "object" ? Params._meta : {};
        if (Meta["io.modelcontextprotocol/protocolVersion"] !== CURRENT_PROTOCOL) {
            return {
                status: 400,
                body: {
                    jsonrpc: "2.0",
                    id: HasId ? Id : null,
                    error: { code: -32021, message: "Unsupported protocol metadata version." }
                }
            };
        }
    }

    if (!HasId) {
        // Legacy initialize notifications are accepted; current Streamable HTTP
        // does not use client-to-server notifications.
        if (Method === "notifications/initialized" && ProtocolVersion !== CURRENT_PROTOCOL) {
            return { status: 202, body: null };
        }
        return {
            status: 400,
            body: { jsonrpc: "2.0", id: null, error: { code: -32600, message: "A JSON-RPC request ID is required." } }
        };
    }

    if (Method === "initialize" && ProtocolVersion !== CURRENT_PROTOCOL) {
        return { status: 200, body: { jsonrpc: "2.0", id: Id, result: BuildLegacyInitialize(Params) } };
    }

    if (Method === "ping") {
        return { status: 200, body: { jsonrpc: "2.0", id: Id, result: {} } };
    }

    if (Method === "tools/list") {
        return { status: 200, body: { jsonrpc: "2.0", id: Id, result: BuildToolListResult() } };
    }

    if (Method === "tools/call") {
        const ToolName = String(Params.name || "");
        if (!ToolDefinitions().some(Tool => Tool.name === ToolName)) {
            return {
                status: 200,
                body: {
                    jsonrpc: "2.0",
                    id: Id,
                    result: TextToolResult({ ok: false, error: "Unknown tool: " + SafeText(ToolName, 100) }, true)
                }
            };
        }

        const Result = CallTool(ToolName, Params.arguments);
        return {
            status: 200,
            body: { jsonrpc: "2.0", id: Id, result: BuildModernResult(Result) }
        };
    }

    return {
        status: 404,
        body: { jsonrpc: "2.0", id: Id, error: { code: -32601, message: "Method not found." } }
    };
}

async function HandleMcpRequest(Request, Response) {
    const Origin = String(Request.headers.origin || "");

    if (!IsAllowedHost(Request)) {
        SendJson(Response, 400, { error: "Unrecognized MCP host." }, "");
        return true;
    }
    if (!IsAllowedOrigin(Request)) {
        SendJson(Response, 403, { error: "MCP origin not allowed." }, "");
        return true;
    }

    if (Request.method === "OPTIONS") {
        const Headers = {
            "Access-Control-Allow-Methods": "POST, OPTIONS",
            "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version, Mcp-Method, Mcp-Name",
            "Access-Control-Max-Age": "600"
        };
        if (Origin) {
            Headers["Access-Control-Allow-Origin"] = Origin;
            Headers["Vary"] = "Origin";
        }
        SendEmpty(Response, 204, Headers);
        return true;
    }

    if (Request.method !== "POST") {
        SendEmpty(Response, 405, { Allow: "POST, OPTIONS" });
        return true;
    }

    const ContentType = String(Request.headers["content-type"] || "").toLowerCase();
    if (!ContentType.startsWith("application/json")) {
        SendJson(Response, 415, { error: "MCP requests must use application/json." }, Origin);
        return true;
    }

    const Accept = String(Request.headers.accept || "");
    if (!Accept.includes("application/json") || !Accept.includes("text/event-stream")) {
        SendJson(Response, 406, { error: "MCP clients must accept application/json and text/event-stream." }, Origin);
        return true;
    }

    let Message;
    try {
        Message = await ReadJsonBody(Request);
    } catch (Error) {
        SendJson(Response, Error.statusCode || 400, { error: SafeText(Error.message, 200) }, Origin);
        return true;
    }

    if (Array.isArray(Message)) {
        SendJson(Response, 400, {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32600, message: "JSON-RPC batch requests are not supported." }
        }, Origin);
        return true;
    }

    const HeaderProtocol = String(Request.headers["mcp-protocol-version"] || "").trim();
    const IsModern = HeaderProtocol === CURRENT_PROTOCOL;
    const ProtocolVersion = IsModern
        ? CURRENT_PROTOCOL
        : (LEGACY_PROTOCOLS.has(HeaderProtocol) ? HeaderProtocol : (HeaderProtocol ? "" : "2025-03-26"));

    if (!ProtocolVersion) {
        SendJson(Response, 400, {
            jsonrpc: "2.0",
            id: Message?.id ?? null,
            error: { code: -32022, message: "Unsupported MCP protocol version." }
        }, Origin);
        return true;
    }

    if (IsModern) {
        const HeaderMethod = String(Request.headers["mcp-method"] || "");
        const HeaderName = String(Request.headers["mcp-name"] || "");
        const BodyMethod = String(Message?.method || "");
        const BodyName = String(Message?.params?.name || "");
        if (!HeaderMethod || HeaderMethod !== BodyMethod) {
            SendJson(Response, 400, {
                jsonrpc: "2.0",
                id: Message?.id ?? null,
                error: { code: -32020, message: "Mcp-Method header does not match the JSON-RPC method." }
            }, Origin);
            return true;
        }
        if (BodyMethod === "tools/call" && (!HeaderName || HeaderName !== BodyName)) {
            SendJson(Response, 400, {
                jsonrpc: "2.0",
                id: Message?.id ?? null,
                error: { code: -32020, message: "Mcp-Name header does not match the requested tool name." }
            }, Origin);
            return true;
        }
    }

    const RpcMethod = String(Message.method || "");
    if (RpcMethod === "tools/call") {
        const ToolName = String(Message.params?.name || "");
        const RequiredScope = BrowserbaseMcp.IsTool(ToolName)
            ? BrowserbaseMcp.RequiredScope(ToolName)
            : (ToolName === "run_chromium_test" ? "chromium:run" : "chromium:read");
        let Principal;
        try {
            Principal = await GetPrincipal(Request);
        } catch (Error) {
            console.error("[StoryRewriteMCP] Token verification failed:", SafeText(Error.message, 180));
            const Headers = {
                "Content-Type": "application/json; charset=utf-8",
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff"
            };
            if (Origin) {
                Headers["Access-Control-Allow-Origin"] = Origin;
                Headers["Vary"] = "Origin";
            }
            Response.writeHead(503, Headers);
            Response.end(JSON.stringify({
                jsonrpc: "2.0",
                id: Message?.id ?? null,
                error: { code: -32003, message: "Token verification is temporarily unavailable." }
            }));
            return true;
        }
        if (!Principal) {
            const Headers = {
                "Content-Type": "application/json; charset=utf-8",
                "Cache-Control": "no-store",
                "WWW-Authenticate": 'Bearer resource_metadata="' + OAuth.ProtectedResourceMetadata + '", scope="' + RequiredScope + '"',
                "X-Content-Type-Options": "nosniff"
            };
            if (Origin) {
                Headers["Access-Control-Allow-Origin"] = Origin;
                Headers["Vary"] = "Origin";
            }
            Response.writeHead(401, Headers);
            Response.end(JSON.stringify({
                jsonrpc: "2.0",
                id: Message?.id ?? null,
                error: { code: -32003, message: "Bearer access token required." }
            }));
            return true;
        }
        if (!String(Principal.scope || "").split(/\s+/).includes(RequiredScope)) {
            SendJson(Response, 403, {
                jsonrpc: "2.0",
                id: Message?.id ?? null,
                error: { code: -32003, message: "The access token does not include the required tool scope." }
            }, Origin);
            return true;
        }
        if (BrowserbaseMcp.IsTool(ToolName)) {
            await BrowserbaseMcp.ProxyTool(ToolName, Message, Response, Origin);
            return true;
        }
    }

    try {
        const Result = await ProcessRpc(Message, ProtocolVersion);
        if (Result.status === 202) {
            SendEmpty(Response, 202);
            return true;
        }
        SendJson(Response, Result.status, Result.body, Origin);
    } catch (Error) {
        console.error("[StoryRewriteMCP] Request failed:", SafeText(Error.message, 200));
        SendJson(Response, 500, {
            jsonrpc: "2.0",
            id: Message?.id ?? null,
            error: { code: -32603, message: "Internal MCP server error." }
        }, Origin);
    }
    return true;
}

module.exports = { HandleMcpRequest };
