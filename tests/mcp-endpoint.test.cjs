"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { HandleMcpRequest } = require("../server-chromium-mcp.js");

process.env.NODE_ENV = "test";
process.env.STORY_REWRITE_MCP_TOKEN = "srmcp-test-token-012345678901234567890123456789";
process.env.STORY_REWRITE_MCP_ALLOWED_HOSTS = "story-rewrite-backend.onrender.com";
process.env.STORY_REWRITE_MCP_ORIGINS = "https://chatgpt.com,http://localhost:6274";

const server = http.createServer(async (request, response) => {
    if (request.url === "/mcp") {
        await HandleMcpRequest(request, response);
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

test("rejects missing bearer authentication", async () => {
    const Result = await Post({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: { _meta: ModernMeta() }
    }, { Authorization: "" });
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
        "get_chromium_test_screenshot"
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
        "Mcp-Method": undefined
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
