"use strict";

const path = require("path");
const Module = require("module");

const OriginalCompile = Module.prototype._compile;
const TargetGeneratedServer = path.resolve(__dirname, "server-v8.js");
let AuthCookiePatchApplied = false;

Module.prototype._compile = function(Content, Filename) {
    if (Filename && path.resolve(Filename) === TargetGeneratedServer) {
        let Source = String(Content);

        const VersionAnchor = "const BackendVersion = 76;";
        if (Source.split(VersionAnchor).length !== 2) {
            throw new Error("server-v32 auth-cookie patch failed: expected backend version 76 exactly once.");
        }
        Source = Source.replace(VersionAnchor, "const BackendVersion = 77;");

        const ReadPairStart = "function ReadStoryAuthPair(Request) {";
        const ReadPairEnd = "\n}\n\nasync function GetStoryAccountByCredentials";
        const ReadPairStartIndex = Source.indexOf(ReadPairStart);
        const ReadPairEndIndex = Source.indexOf(ReadPairEnd, ReadPairStartIndex);
        if (ReadPairStartIndex < 0 || ReadPairEndIndex <= ReadPairStartIndex) {
            throw new Error("server-v32 auth-cookie patch failed: auth pair reader boundaries.");
        }

        const NewPairReader = [
            "function ReadStoryAuthPair(Request) {",
            '    const SessionToken = String(Request.headers["x-story-session"] || "").trim();',
            '    const Authorization = String(Request.headers.authorization || "");',
            '    const BearerToken = Authorization.startsWith("Bearer ") ? Authorization.slice(7).trim() : "";',
            "",
            "    // If either header is present, require the complete matching pair.",
            "    // Never combine a partial header pair with a different browser cookie.",
            "    if (SessionToken || Authorization) {",
            '        if (!/^srs_[A-Za-z0-9_-]{60,80}$/.test(SessionToken) ||',
            '            !/^srb_[A-Za-z0-9_-]{60,80}$/.test(BearerToken)) return null;',
            "        return { sessionToken: SessionToken, bearerToken: BearerToken };",
            "    }",
            "",
            "    return StoryAuthCookie.read(Request);",
            "}"
        ].join("\n");
        Source = Source.slice(0, ReadPairStartIndex)
            + NewPairReader
            + Source.slice(ReadPairEndIndex + 2);

        const HandleApiAnchor = "async function HandleApi(Request, Response, RequestPath, Origin) {";
        const CookieHelpers = [
            'const StoryAuthCookie = require("./server-auth-cookie.js");',
            "",
            "function SetStoryAuthCookie(Response, Credentials) {",
            "    StoryAuthCookie.set(Response, Credentials);",
            "}",
            "",
            "function ClearStoryAuthCookie(Response) {",
            "    StoryAuthCookie.clear(Response);",
            "}",
            ""
        ].join("\n");
        if (Source.split(HandleApiAnchor).length !== 2) {
            throw new Error("server-v32 auth-cookie patch failed: API handler insertion anchor.");
        }
        Source = Source.replace(HandleApiAnchor, CookieHelpers + HandleApiAnchor);

        const SendJsonAnchor = [
            '    if (Origin && IsAllowedOrigin(Origin)) Headers["Access-Control-Allow-Origin"] = Origin;',
            "    Response.writeHead(Status, Headers);"
        ].join("\n");
        const SendJsonReplacement = [
            '    if (Origin && IsAllowedOrigin(Origin)) Headers["Access-Control-Allow-Origin"] = Origin;',
            '    const PendingSetCookie = typeof Response.getHeader === "function" ? Response.getHeader("Set-Cookie") : null;',
            '    if (PendingSetCookie) Headers["Set-Cookie"] = PendingSetCookie;',
            "    Response.writeHead(Status, Headers);"
        ].join("\n");
        if (Source.split(SendJsonAnchor).length !== 2) {
            throw new Error("server-v32 auth-cookie patch failed: JSON response cookie header anchor.");
        }
        Source = Source.replace(SendJsonAnchor, SendJsonReplacement);

        const MigrationAnchor = '    if (RequestPath === "/api/session/migrate") return SendJson(Response, 410, { error: "Legacy token migration is disabled. Please sign in again." }, Origin);';
        const RestoreRoute = [
            '    if (RequestPath === "/api/session/restore" && Request.method === "POST") {',
            "        const Pair = StoryAuthCookie.read(Request);",
            "        if (!Pair) {",
            "            ClearStoryAuthCookie(Response);",
            '            return SendJson(Response, 401, { error: "Sign in required." }, Origin);',
            "        }",
            "",
            "        try {",
            "            const Auth = await GetStoryAccountByCredentials(Pair.sessionToken, Pair.bearerToken);",
            "            if (!Auth?.account) {",
            "                ClearStoryAuthCookie(Response);",
            '                return SendJson(Response, 401, { error: "Sign in required." }, Origin);',
            "            }",
            "",
            "            SetStoryAuthCookie(Response, Pair);",
            "            return SendJson(Response, 200, {",
            "                sessionToken: Pair.sessionToken,",
            "                bearerToken: Pair.bearerToken,",
            "                profile: PublicProfile(Auth.account)",
            "            }, Origin);",
            "        } catch (Error) {",
            '            console.error("Session restore failed", String(Error?.message || Error).slice(0, 180));',
            '            return SendJson(Response, 503, { error: "Account database unavailable." }, Origin);',
            "        }",
            "    }"
        ].join("\n");
        if (Source.split(MigrationAnchor).length !== 2) {
            throw new Error("server-v32 auth-cookie patch failed: session restore route anchor.");
        }
        Source = Source.replace(MigrationAnchor, MigrationAnchor + "\n" + RestoreRoute);

        const RegisterAnchor = [
            "            const Credentials = await IssueStoryAuthCredentials(Account);",
            "            return SendJson(Response, 201, {"
        ].join("\n");
        const RegisterReplacement = [
            "            const Credentials = await IssueStoryAuthCredentials(Account);",
            "            SetStoryAuthCookie(Response, Credentials);",
            "            return SendJson(Response, 201, {"
        ].join("\n");
        if (Source.split(RegisterAnchor).length !== 2) {
            throw new Error("server-v32 auth-cookie patch failed: registration cookie anchor.");
        }
        Source = Source.replace(RegisterAnchor, RegisterReplacement);

        const LoginAnchor = [
            "            const Credentials = await IssueStoryAuthCredentials(Account);",
            "            return SendJson(Response, 200, {"
        ].join("\n");
        const LoginReplacement = [
            "            const Credentials = await IssueStoryAuthCredentials(Account);",
            "            SetStoryAuthCookie(Response, Credentials);",
            "            return SendJson(Response, 200, {"
        ].join("\n");
        if (Source.split(LoginAnchor).length !== 2) {
            throw new Error("server-v32 auth-cookie patch failed: login cookie anchor.");
        }
        Source = Source.replace(LoginAnchor, LoginReplacement);

        const InvalidAuthAnchor = '    if (!Account || !StoryAuthContext) return SendJson(Response, 401, { error: "Sign in required." }, Origin);';
        const InvalidAuthReplacement = [
            "    if (!Account || !StoryAuthContext) {",
            "        ClearStoryAuthCookie(Response);",
            '        return SendJson(Response, 401, { error: "Sign in required." }, Origin);',
            "    }"
        ].join("\n");
        if (Source.split(InvalidAuthAnchor).length !== 2) {
            throw new Error("server-v32 auth-cookie patch failed: invalid-session clearing anchor.");
        }
        Source = Source.replace(InvalidAuthAnchor, InvalidAuthReplacement);

        const LogoutAnchor = "            return SendJson(Response, 200, { ok: true, revoked: Revoked }, Origin);";
        if (Source.split(LogoutAnchor).length !== 2) {
            throw new Error("server-v32 auth-cookie patch failed: logout response anchor.");
        }
        Source = Source.replace(
            LogoutAnchor,
            "            ClearStoryAuthCookie(Response);\n" + LogoutAnchor
        );

        AuthCookiePatchApplied = true;
        return OriginalCompile.call(this, Source, Filename);
    }

    return OriginalCompile.call(this, Content, Filename);
};

try {
    require("./server-v31.js");
} finally {
    Module.prototype._compile = OriginalCompile;
}

if (!AuthCookiePatchApplied) {
    throw new Error("server-v32 persistent authentication patch did not attach to the active backend.");
}
