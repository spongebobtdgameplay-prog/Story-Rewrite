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
        Source = Source.replace(VersionAnchor, "const BackendVersion = 86;");

        const LoginAccountAnchor = "            const Account = await GetAccountByUsername(Username);";
        const LoginAccountReplacement = LoginAccountAnchor + "\n" + [
            "            const ActiveAccount = Account ? await Database.query(",
            "                \"SELECT 1 FROM accounts WHERE account_id = $1 AND deleted_at IS NULL LIMIT 1\",",
            "                [Account.accountId]",
            "            ) : null;"
        ].join("\n");
        if (Source.split(LoginAccountAnchor).length !== 2) {
            throw new Error("server-v35 account lifecycle patch failed: login account anchor.");
        }
        Source = Source.replace(LoginAccountAnchor, LoginAccountReplacement);

        const LoginFailureAnchor = "            if (!Account || !UsernameIsValid || !PasswordIsValid || !PasswordMatchesResult) {";
        const ActiveLoginFailure = "            if (!Account || !ActiveAccount?.rowCount || !UsernameIsValid || !PasswordIsValid || !PasswordMatchesResult) {";
        if (Source.split(LoginFailureAnchor).length !== 2) {
            throw new Error("server-v35 account lifecycle patch failed: deleted-account login guard.");
        }
        Source = Source.replace(LoginFailureAnchor, ActiveLoginFailure);
        const DeleteAccountStart = '    if (RequestPath === "/api/account" && Request.method === "DELETE") {';
        const DeleteAccountEnd = '    if (RequestPath === "/api/account/reset" && Request.method === "POST") {';
        const DeleteAccountStartIndex = Source.indexOf(DeleteAccountStart);
        const DeleteAccountEndIndex = Source.indexOf(DeleteAccountEnd, DeleteAccountStartIndex + DeleteAccountStart.length);
        if (DeleteAccountStartIndex < 0 || DeleteAccountEndIndex <= DeleteAccountStartIndex) {
            throw new Error("server-v35 account lifecycle patch failed: account deletion route boundaries.");
        }
        const SoftDeleteRoute = `    if (RequestPath === "/api/account" && Request.method === "DELETE") {
        try {
            const Result = await StoryRewriteAccountLifecycle.softDeleteAccount(Database, Account, EnsureStoryTrustPassSchema, UsernameKey);
            if (Result.rowCount === 0) return SendJson(Response, 404, { error: "Account not found." }, Origin);

            RemoveUsernameFromRooms(Account.username);
            DisconnectDeletedAccountSockets(Account.username);
            ClearStorySessionCookie(Response);
            ClearStoryRewriteAuthCookies(Response);
            return SendJson(Response, 200, { ok: true }, Origin);
        } catch (Error) {
            console.error("Account deletion failed", Error);
            return SendJson(Response, 500, { error: "Could not delete the account." }, Origin);
        }
    }

`;
        Source = Source.slice(0, DeleteAccountStartIndex) + SoftDeleteRoute + Source.slice(DeleteAccountEndIndex);



        const SocialSearchStart = "async function SearchStorySocialUsers(CurrentUsername, QueryValue) {";
        const SocialSearchEnd = "\\n}\\n\\nasync function LoadStoryConversation";
        const SocialSearchStartIndex = Source.indexOf(SocialSearchStart);
        const SocialSearchEndIndex = Source.indexOf(SocialSearchEnd, SocialSearchStartIndex + SocialSearchStart.length);
        if (SocialSearchStartIndex < 0 || SocialSearchEndIndex <= SocialSearchStartIndex) {
            throw new Error("server-v35 account tombstone patch failed: social search boundaries.");
        }
        const SocialSearchFunction = `async function SearchStorySocialUsers(CurrentUsername, QueryValue) {
    await EnsureStorySocialSchema();
    const RawQuery = String(QueryValue || "").trim().slice(0, 40);
    const QueryKey = UsernameKey(RawQuery);
    if (!QueryKey) return [];

    const CurrentKey = UsernameKey(CurrentUsername);
    const Pattern = QueryKey + "%";
    let DeletedMatch = null;

    // Only an exact, valid username lookup can reveal the public tombstone.
    // Prefix searches never enumerate deleted accounts or expose their details.
    if (/^[A-Za-z0-9_]{3,20}$/.test(RawQuery)) {
        const DeletedResult = await Database.query(
            "SELECT username FROM accounts WHERE username_key = $1 AND deleted_at IS NOT NULL LIMIT 1",
            [QueryKey]
        );
        if (DeletedResult.rowCount) {
            DeletedMatch = {
                username: String(DeletedResult.rows[0].username || RawQuery),
                deleted: true
            };
        }
    }

    const Result = await Database.query(
        "SELECT username_key, username, save_data, created_at, presence_status, presence_until, last_seen_at " +
        "FROM accounts " +
        "WHERE username_key LIKE $1 AND deleted_at IS NULL " +
        "ORDER BY CASE WHEN username_key = $2 THEN 0 WHEN username_key LIKE $1 THEN 1 ELSE 2 END, username_key ASC " +
        "LIMIT $3",
        [Pattern, CurrentKey, Math.max(1, StorySocialSearchMaxResults - (DeletedMatch ? 1 : 0))]
    );

    const Users = Result.rows.map(Row => BuildStorySocialUser(Row, CurrentKey));
    return DeletedMatch ? [DeletedMatch, ...Users] : Users;
}`;
        Source = Source.slice(0, SocialSearchStartIndex)
            + SocialSearchFunction
            + Source.slice(SocialSearchEndIndex + SocialSearchEnd.length - "\\n\\nasync function LoadStoryConversation".length);

        const HttpServerAnchor = "const HttpServer = http.createServer(async (Request, Response) => {";
        if (Source.split(HttpServerAnchor).length !== 2) {
            throw new Error("server-v35 MCP patch failed: HTTP server anchor.");
        }
        Source = Source.replace(
            HttpServerAnchor,
            'const StoryRewriteMcp = require("./server-chromium-mcp.js");\n' +
            'const StoryRewriteOAuth = require("./server-chromium-oauth.js");\n' +
            'const StoryRewriteAccountLifecycle = require("./server-account-lifecycle.js");\n' +
            'const StoryRewriteLifecycleCookie = require("./server-auth-cookie.js");\n\n' +
            "function ClearStoryRewriteAuthCookies(Response) {\n" +
            "    const Existing = typeof Response.getHeader === \"function\" ? Response.getHeader(\"Set-Cookie\") : null;\n" +
            "    const Cookies = Array.isArray(Existing) ? [...Existing] : (Existing ? [Existing] : []);\n" +
            "    const NewCookies = [];\n" +
            "    StoryRewriteLifecycleCookie.clear({ setHeader(Name, Value) {\n" +
            "        if (Name === \"Set-Cookie\") NewCookies.push(...(Array.isArray(Value) ? Value : [Value]));\n" +
            "    } });\n" +
            "    Response.setHeader(\"Set-Cookie\", [...Cookies, ...NewCookies]);\n" +
            "}\n\n" + HttpServerAnchor
        );

        const RequestRouterAnchor =
            '    const Origin = String(Request.headers.origin || "");\n\n' +
            '    if (RequestPath.startsWith("/api/")) {';
        if (Source.split(RequestRouterAnchor).length !== 2) {
            throw new Error("server-v35 MCP patch failed: request router anchor.");
        }
        Source = Source.replace(
            RequestRouterAnchor,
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
