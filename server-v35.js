"use strict";

const path = require("node:path");
const Module = require("node:module");

const OriginalCompile = Module.prototype._compile;
const TargetGeneratedServer = path.resolve(__dirname, "server-v8.js");
let ChromiumMcpPatchApplied = false;

Module.prototype._compile = function(Content, Filename) {
    if (Filename && path.resolve(Filename) === TargetGeneratedServer) {
        let Source = String(Content);

        const VersionAnchor = "const BackendVersion = 83;";
        if (Source.split(VersionAnchor).length !== 2) {
            throw new Error("server-v35 MCP patch failed: expected backend version 83 exactly once.");
        }
        Source = Source.replace(VersionAnchor, "const BackendVersion = 84;");

        const HttpServerAnchor = "const HttpServer = http.createServer(async (Request, Response) => {";
        if (Source.split(HttpServerAnchor).length !== 2) {
            throw new Error("server-v35 MCP patch failed: HTTP server anchor.");
        }
        Source = Source.replace(
            HttpServerAnchor,
            'const StoryRewriteMcp = require("./server-chromium-mcp.js");\n' +
            'const StoryRewriteOAuth = require("./server-chromium-oauth.js");\n\n' + HttpServerAnchor
        );

        const RequestRouterAnchor =
            '    const Origin = String(Request.headers.origin || "");\n\n' +
            '    if (RequestPath === "/.well-known/oauth-protected-resource" || RequestPath === "/.well-known/oauth-authorization-server" || RequestPath.startsWith("/oauth/")) {\n' +
            '        const OAuthUrl = new URL(Request.url, "https://story-rewrite-backend.onrender.com");\n' +
            '        await StoryRewriteOAuth.HandleOAuthRequest(Request, Response, RequestPath, OAuthUrl);\n' +
            '        return;\n' +
            '    }\n\n' +
            '    if (RequestPath === "/mcp") {\n' +
            '        await StoryRewriteMcp.HandleMcpRequest(Request, Response);\n' +
            '        return;\n' +
            '    }\n\n' +
            '    if (RequestPath.startsWith("/api/")) {';
        if (Source.split(RequestRouterAnchor).length !== 2) {
            throw new Error("server-v35 MCP patch failed: request router anchor.");
        }
        Source = Source.replace(
            RequestRouterAnchor,
            '    const Origin = String(Request.headers.origin || "");\n\n' +
            '    if (RequestPath === "/mcp") {\n' +
            '        await StoryRewriteMcp.HandleMcpRequest(Request, Response);\n' +
            '        return;\n' +
            '    }\n\n' +
            '    if (RequestPath.startsWith("/api/")) {'
        );

        ChromiumMcpPatchApplied = true;
        return OriginalCompile.call(this, Source, Filename);
    }

    return OriginalCompile.call(this, Content, Filename);
};

try {
    require("./server-v34.js");
} finally {
    Module.prototype._compile = OriginalCompile;
}

if (!ChromiumMcpPatchApplied) {
    throw new Error("server-v35 Chromium MCP patch did not attach.");
}
