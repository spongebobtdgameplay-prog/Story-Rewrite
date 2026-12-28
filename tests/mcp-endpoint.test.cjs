"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { HandleMcpRequest } = require("../server-chromium-mcp.js");
const { HandleOAuthRequest } = require("../server-chromium-oauth.js");

process.env.NODE_ENV = "test";
process.env.STORY_REWRITE_MCP_TOKEN = "srmcp-test-token-012345678901234567890123456789";
process.env.STORY_REWRITE_MCP_ALLOWED_HOSTS = "story-rewrite-backend.onrender.com";
process.env.STORY_REWRITE_MCP_ORIGINS = "https://chatgpt.com,http://localhost:6274";

const server = http.createServer(async (request, response) => {
    const ParsedUrl = new URL(request.url, "http://localhost");
    const RequestPath = ParsedUrl.pathname;
    if (RequestPath === "/mcp") {
        await HandleMcpRequest(request, response);
        return;
    }
    if (RequestPath.startsWith("/oauth/") || RequestPath.startsWith("/.well-known/oauth-")) {
        await HandleOAuthRequest(request, response, RequestPath, ParsedUrl);
        return;
    }
    response.writeHead(404);
    response.end();
});

let baseUrl = "";

test.before(async () => {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    baseUrl = "http://127.0.0.1:" + address.port + "/mcp";
});

test.after(async () => {
    await new Promise(resolve => server.close(resolve));
});

function Headers(Extra = {}) {
    return {
        Authorization: "Bearer " + process.env.STORY_REWRITE_MCP_TOKEN,
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "tools/list",
        Host: "story-rewrite-backend.onrender.com",
        ...Extra
    };
}

function ModernMeta() {
    return {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientInfo": { name: "story-rewrite-mcp-tests", version: "1.0.0" },
        "io.modelcontextprotocol/clientCapabilities": {}
    };
}

async function Post(Body, ExtraHeaders = {}) {
    const Response = await fetch(baseUrl, {
        method: "POST",
        headers: Headers(ExtraHeaders),
        body: JSON.stringify(Body)
    });
    const Text = await Response.text();
    return {
        status: Response.status,
        headers: Response.headers,
        body: Text ? JSON.parse(Text) : null
    };
}

test("rejects unauthenticated diagnostic tool calls", async () => {
    const Result = await Post({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
            name: "list_chromium_test_runs",
            arguments: {},
            _meta: ModernMeta()
        }
    }, {
        Authorization: "",
        "Mcp-Method": "tools/call",
        "Mcp-Name": "list_chromium_test_runs"
    });
    assert.equal(Result.status, 401);
});

test("rejects unapproved Origin values", async () => {
    const Result = await Post({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: { _meta: ModernMeta() }
    }, { Origin: "https://untrusted.example" });
    assert.equal(Result.status, 403);
});

test("serves current MCP tools/list over Streamable HTTP", async () => {
    const Result = await Post({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/list",
        params: { _meta: ModernMeta() }
    });
    assert.equal(Result.status, 200);
    assert.equal(Result.body.jsonrpc, "2.0");
    assert.equal(Result.body.id, 3);
    const Tools = Result.body.result.tools.map(tool => tool.name);
    assert.deepEqual(Tools, [
        "run_chromium_test",
        "list_chromium_test_runs",
        "get_chromium_test_status",
        "get_chromium_test_report",
        "get_chromium_test_screenshot",
        "browserbase_start_session",
        "browserbase_navigate",
        "browserbase_act",
        "browserbase_observe",
        "browserbase_extract",
        "browserbase_end_session"
    ]);
    assert.equal(
        Result.body.result._meta["io.modelcontextprotocol/serverInfo"].name,
        "story-rewrite-chromium"
    );
});

test("rejects mismatched MCP method headers", async () => {
    const Result = await Post({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/list",
        params: { _meta: ModernMeta() }
    }, { "Mcp-Method": "tools/call" });
    assert.equal(Result.status, 400);
    assert.equal(Result.body.error.code, -32020);
});

test("supports legacy initialize clients", async () => {
    const Result = await Post({
        jsonrpc: "2.0",
        id: 5,
        method: "initialize",
        params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "legacy-test", version: "1.0.0" }
        }
    }, {
        "MCP-Protocol-Version": "2025-11-25",
    });
    assert.equal(Result.status, 200);
    assert.equal(Result.body.result.protocolVersion, "2025-11-25");
    assert.equal(Result.body.result.serverInfo.name, "story-rewrite-chromium");
});

test("returns a 405 response for unsupported GET stream", async () => {
    const Response = await fetch(baseUrl, {
        method: "GET",
        headers: {
            Authorization: "Bearer " + process.env.STORY_REWRITE_MCP_TOKEN,
            Host: "story-rewrite-backend.onrender.com"
        }
    });
    assert.equal(Response.status, 405);
});


test("allows unauthenticated tools/list and advertises per-tool OAuth scopes", async () => {
    const Result = await Post({
        jsonrpc: "2.0",
        id: 6,
        method: "tools/list",
        params: { _meta: ModernMeta() }
    }, { Authorization: "" });
    assert.equal(Result.status, 200);
    const Tools = Result.body.result.tools;
    assert.deepEqual(Tools[0]._meta.securitySchemes, [
        { type: "oauth2", scopes: ["chromium:run"] }
    ]);
    assert.deepEqual(Tools[1]._meta.securitySchemes, [
        { type: "oauth2", scopes: ["chromium:read"] }
    ]);
});

test("requires an OAuth or bootstrap bearer token for tool calls", async () => {
    const Result = await Post({
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: {
            name: "list_chromium_test_runs",
            arguments: {},
            _meta: ModernMeta()
        }
    }, {
        Authorization: "",
        "Mcp-Method": "tools/call",
        "Mcp-Name": "list_chromium_test_runs"
    });
    assert.equal(Result.status, 401);
    assert.match(Result.headers.get("www-authenticate") || "", /oauth-protected-resource/);
});

test("bootstrap bearer key can call a read-only diagnostic tool", async () => {
    const Result = await Post({
        jsonrpc: "2.0",
        id: 8,
        method: "tools/call",
        params: {
            name: "list_chromium_test_runs",
            arguments: {},
            _meta: ModernMeta()
        }
    }, {
        "Mcp-Method": "tools/call",
        "Mcp-Name": "list_chromium_test_runs"
    });
    assert.equal(Result.status, 200);
    assert.equal(Result.body.result.structuredContent.ok, true);
});

test("publishes protected-resource and authorization-server metadata", async () => {
    const Protected = await fetch(baseUrl.replace("/mcp", "/.well-known/oauth-protected-resource"));
    const ProtectedBody = await Protected.json();
    assert.equal(Protected.status, 200);
    assert.equal(ProtectedBody.resource, "https://story-rewrite-backend.onrender.com");
    assert.deepEqual(ProtectedBody.scopes_supported, ["chromium:read", "chromium:run", "offline_access"]);

    const Authorization = await fetch(baseUrl.replace("/mcp", "/.well-known/oauth-authorization-server"));
    const AuthorizationBody = await Authorization.json();
    assert.equal(Authorization.status, 200);
    assert.equal(AuthorizationBody.authorization_endpoint, "https://story-rewrite-backend.onrender.com/oauth/authorize");
    assert.equal(AuthorizationBody.token_endpoint, "https://story-rewrite-backend.onrender.com/oauth/token");
    assert.deepEqual(AuthorizationBody.code_challenge_methods_supported, ["S256"]);
    assert.deepEqual(AuthorizationBody.scopes_supported, ["chromium:read", "chromium:run", "offline_access"]);
    assert.ok(AuthorizationBody.grant_types_supported.includes("refresh_token"));
});


test("advertises scoped Browserbase session tools", async () => {
    const Result = await Post({
        jsonrpc: "2.0",
        id: 9,
        method: "tools/list",
        params: { _meta: ModernMeta() }
    }, { Authorization: "" });
    assert.equal(Result.status, 200);
    const Tools = Result.body.result.tools;
    const Start = Tools.find(tool => tool.name === "browserbase_start_session");
    const Navigate = Tools.find(tool => tool.name === "browserbase_navigate");
    const Act = Tools.find(tool => tool.name === "browserbase_act");
    const Observe = Tools.find(tool => tool.name === "browserbase_observe");
    const End = Tools.find(tool => tool.name === "browserbase_end_session");
    assert.deepEqual(Start._meta.securitySchemes, [{ type: "oauth2", scopes: ["chromium:run"] }]);
    assert.deepEqual(Navigate.inputSchema.required, ["url", "sessionId"]);
    assert.deepEqual(Act.inputSchema.required, ["action", "sessionId"]);
    assert.deepEqual(Act._meta.securitySchemes, [{ type: "oauth2", scopes: ["chromium:run"] }]);
    assert.deepEqual(Observe._meta.securitySchemes, [{ type: "oauth2", scopes: ["chromium:read"] }]);
    assert.deepEqual(End.inputSchema.required, ["sessionId"]);
});

test("proxies Browserbase calls using the server-side API key and explicit session ID", async () => {
    const OriginalFetch = global.fetch;
    const OriginalKey = process.env.BROWSERBASE_API_KEY;
    process.env.BROWSERBASE_API_KEY = "browserbase-test-key";
    let UpstreamUrl = null;
    let UpstreamOptions = null;
    global.fetch = async (url, options) => {
        if (String(url).startsWith("https://mcp.browserbase.com/mcp")) {
            UpstreamUrl = String(url);
            UpstreamOptions = options;
            return new Response(JSON.stringify({
                jsonrpc: "2.0",
                id: 10,
                result: {
                    content: [{ type: "text", text: "Navigated to Story Rewrite." }],
                    structuredContent: { ok: true, sessionId: "bb-session-test" },
                    isError: false
                }
            }), { status: 200, headers: { "content-type": "application/json" } });
        }
        return OriginalFetch(url, options);
    };

    try {
        const Result = await Post({
            jsonrpc: "2.0",
            id: 10,
            method: "tools/call",
            params: {
                name: "browserbase_navigate",
                arguments: {
                    url: "https://www.storyrewritegame.com/privacy.html",
                    sessionId: "bb-session-test"
                },
                _meta: ModernMeta()
            }
        }, {
            "Mcp-Method": "tools/call",
            "Mcp-Name": "browserbase_navigate"
        });
        assert.equal(Result.status, 200);
        assert.equal(Result.body.result.structuredContent.ok, true);
        assert.match(UpstreamUrl, /browserbaseApiKey=browserbase-test-key/);
        const UpstreamBody = JSON.parse(UpstreamOptions.body);
        assert.equal(UpstreamBody.params.name, "navigate");
        assert.equal(UpstreamBody.params.arguments.sessionId, "bb-session-test");
        assert.equal(UpstreamBody.params.arguments.url, "https://www.storyrewritegame.com/privacy.html");
        assert.equal(UpstreamOptions.headers["Mcp-Name"], "navigate");
    } finally {
        global.fetch = OriginalFetch;
        if (OriginalKey === undefined) delete process.env.BROWSERBASE_API_KEY;
        else process.env.BROWSERBASE_API_KEY = OriginalKey;
    }
});

test("rejects Browserbase navigation outside Story Rewrite domains before upstream call", async () => {
    const OriginalFetch = global.fetch;
    const OriginalKey = process.env.BROWSERBASE_API_KEY;
    process.env.BROWSERBASE_API_KEY = "browserbase-test-key";
    let UpstreamCalled = false;
    global.fetch = async (url, options) => {
        if (String(url).startsWith("https://mcp.browserbase.com/mcp")) {
            UpstreamCalled = true;
            return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
        }
        return OriginalFetch(url, options);
    };

    try {
        const Result = await Post({
            jsonrpc: "2.0",
            id: 11,
            method: "tools/call",
            params: {
                name: "browserbase_navigate",
                arguments: { url: "https://example.com/", sessionId: "bb-session-test" },
                _meta: ModernMeta()
            }
        }, {
            "Mcp-Method": "tools/call",
            "Mcp-Name": "browserbase_navigate"
        });
        assert.equal(Result.status, 200);
        assert.equal(Result.body.result.isError, true);
        assert.match(Result.body.result.structuredContent.error, /restricted/);
        assert.equal(UpstreamCalled, false);
    } finally {
        global.fetch = OriginalFetch;
        if (OriginalKey === undefined) delete process.env.BROWSERBASE_API_KEY;
        else process.env.BROWSERBASE_API_KEY = OriginalKey;
    }
});
