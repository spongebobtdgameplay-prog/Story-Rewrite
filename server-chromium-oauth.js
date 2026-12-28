"use strict";

const crypto = require("node:crypto");
const { Pool } = require("pg");

const ISSUER = "https://story-rewrite-backend.onrender.com";
const RESOURCE = ISSUER;
const PROTECTED_RESOURCE_METADATA = ISSUER + "/.well-known/oauth-protected-resource";
const SCOPES = new Set(["chromium:read", "chromium:run", "offline_access"]);
const ACCESS_TOKEN_LIFETIME_SECONDS = 3600;
const REFRESH_TOKEN_LIFETIME_DAYS = 30;
const AUTH_CODE_LIFETIME_SECONDS = 120;
const AUTH_FLOW_LIFETIME_MS = 10 * 60 * 1000;
const MAX_BODY_BYTES = 32 * 1024;
const MAX_PENDING_FLOWS = 100;
const MAX_AUTH_ATTEMPTS_PER_FLOW = 5;
const MAX_CLIENT_REGISTRATIONS_PER_HOUR = 30;
const RegistrationTimes = [];

let Database = null;
let SchemaPromise = null;
const PendingFlows = new Map();

function GetDatabase() {
    if (Database) return Database;
    const ConnectionString = String(process.env.DATABASE_URL || "").trim();
    if (!ConnectionString) return null;
    Database = new Pool({
        connectionString: ConnectionString,
        ssl: { rejectUnauthorized: false },
        max: 2,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 10000
    });
    return Database;
}

async function EnsureSchema() {
    const PoolValue = GetDatabase();
    if (!PoolValue) throw new Error("MCP OAuth requires the configured PostgreSQL database.");
    if (!SchemaPromise) {
        SchemaPromise = (async () => {
            await PoolValue.query(
                "CREATE TABLE IF NOT EXISTS story_rewrite_mcp_oauth_clients (" +
                "client_id TEXT PRIMARY KEY, client_name VARCHAR(120) NOT NULL, " +
                "redirect_uris JSONB NOT NULL, grant_types JSONB NOT NULL, " +
                "response_types JSONB NOT NULL, token_endpoint_auth_method VARCHAR(32) NOT NULL DEFAULT 'none', " +
                "created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())"
            );
            await PoolValue.query(
                "CREATE TABLE IF NOT EXISTS story_rewrite_mcp_oauth_codes (" +
                "code_hash CHAR(64) PRIMARY KEY, client_id TEXT NOT NULL, redirect_uri TEXT NOT NULL, " +
                "code_challenge VARCHAR(128) NOT NULL, resource TEXT NOT NULL, scope TEXT NOT NULL, " +
                "expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())"
            );
            await PoolValue.query(
                "CREATE INDEX IF NOT EXISTS story_rewrite_mcp_oauth_codes_expiry_idx " +
                "ON story_rewrite_mcp_oauth_codes (expires_at)"
            );
            await PoolValue.query(
                "CREATE TABLE IF NOT EXISTS story_rewrite_mcp_oauth_tokens (" +
                "token_hash CHAR(64) PRIMARY KEY, token_type VARCHAR(16) NOT NULL, client_id TEXT NOT NULL, " +
                "resource TEXT NOT NULL, scope TEXT NOT NULL, subject VARCHAR(80) NOT NULL, " +
                "expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), " +
                "revoked_at TIMESTAMPTZ)"
            );
            await PoolValue.query(
                "CREATE INDEX IF NOT EXISTS story_rewrite_mcp_oauth_tokens_owner_idx " +
                "ON story_rewrite_mcp_oauth_tokens (client_id, token_type, expires_at)"
            );
        })().catch(Error => {
            SchemaPromise = null;
            throw Error;
        });
    }
    return SchemaPromise;
}

function HashValue(Value) {
    const Secret = String(process.env.SESSION_SECRET || "");
    if (Buffer.byteLength(Secret, "utf8") < 32) {
        throw new Error("The persistent SESSION_SECRET is unavailable for MCP OAuth.");
    }
    return crypto.createHmac("sha256", Secret)
        .update("story-rewrite-mcp-oauth-v1:")
        .update(String(Value || ""))
        .digest("hex");
}

function ConstantTimeEqual(Expected, Supplied) {
    const A = Buffer.from(String(Expected || ""), "utf8");
    const B = Buffer.from(String(Supplied || ""), "utf8");
    return A.length === B.length && A.length > 0 && crypto.timingSafeEqual(A, B);
}

function SendJson(Response, Status, Value, ExtraHeaders = {}) {
    Response.writeHead(Status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "Pragma": "no-cache",
        "X-Content-Type-Options": "nosniff",
        ...ExtraHeaders
    });
    Response.end(JSON.stringify(Value));
}

function SendText(Response, Status, Value, ExtraHeaders = {}) {
    Response.writeHead(Status, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        ...ExtraHeaders
    });
    Response.end(String(Value || ""));
}

function SendHtml(Response, Status, Html, ExtraHeaders = {}) {
    Response.writeHead(Status, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Pragma": "no-cache",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        ...ExtraHeaders
    });
    Response.end(Html);
}

function EscapeHtml(Value) {
    return String(Value || "").replace(/[&<>"']/g, Character => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[Character]);
}

function GetBootstrapSecret() {
    return String(process.env.STORY_REWRITE_MCP_TOKEN || "");
}

function ReadCookie(Request, Name) {
    const Header = String(Request.headers.cookie || "");
    for (const Part of Header.split(";")) {
        const Index = Part.indexOf("=");
        if (Index < 0) continue;
        if (Part.slice(0, Index).trim() === Name) {
            return decodeURIComponent(Part.slice(Index + 1).trim());
        }
    }
    return "";
}

async function ReadBody(Request, Maximum = MAX_BODY_BYTES) {
    const Chunks = [];
    let Total = 0;
    for await (const Chunk of Request) {
        Total += Chunk.length;
        if (Total > Maximum) {
            const Error = new Error("Request body is too large.");
            Error.statusCode = 413;
            throw Error;
        }
        Chunks.push(Chunk);
    }
    return Buffer.concat(Chunks).toString("utf8");
}

async function ReadForm(Request) {
    const ContentType = String(Request.headers["content-type"] || "").toLowerCase();
    if (!ContentType.startsWith("application/x-www-form-urlencoded")) {
        const Error = new Error("Expected application/x-www-form-urlencoded.");
        Error.statusCode = 415;
        throw Error;
    }
    return new URLSearchParams(await ReadBody(Request));
}

function PrunePendingFlows() {
    const Now = Date.now();
    for (const [Id, Flow] of PendingFlows) {
        if (Flow.expiresAt <= Now) PendingFlows.delete(Id);
    }
    if (PendingFlows.size > MAX_PENDING_FLOWS) {
        const Oldest = [...PendingFlows.entries()].sort((A, B) => A[1].createdAt - B[1].createdAt);
        for (const [Id] of Oldest.slice(0, PendingFlows.size - MAX_PENDING_FLOWS)) {
            PendingFlows.delete(Id);
        }
    }
}

function AllowRedirectUri(Value) {
    try {
        const Url = new URL(String(Value));
        if (Url.username || Url.password || Url.hash) return false;
        if (Url.protocol === "https:" && Url.hostname === "chatgpt.com") {
            return Url.pathname === "/connector_platform_oauth_redirect"
                || Url.pathname.startsWith("/connector/oauth/");
        }
        if (Url.protocol === "https:" && Url.hostname === "claude.ai") {
            return !Url.port
                && !Url.search
                && Url.pathname === "/api/mcp/auth_callback";
        }
        return Url.protocol === "http:"
            && ["127.0.0.1", "[::1]", "localhost"].includes(Url.hostname);
    } catch {
        return false;
    }
}

function AllowedScopes(Value) {
    const Values = [...new Set(String(Value || "").split(/\s+/).filter(Boolean))];
    return Values.length > 0 && Values.every(Scope => SCOPES.has(Scope))
        ? Values.join(" ")
        : "";
}

function AuthorizationPage(FlowId) {
    return [
        "<!doctype html>",
        '<html lang="en"><head><meta charset="utf-8">',
        '<meta name="viewport" content="width=device-width,initial-scale=1">',
        "<title>Authorize Story Rewrite diagnostics</title>",
        "<style>",
        ":root{color-scheme:dark;font:16px system-ui,sans-serif;background:#10131a;color:#eef2f8}",
        "body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;box-sizing:border-box}",
        "main{width:min(100%,480px);padding:28px;border:1px solid #343b49;border-radius:18px;background:#181e29;box-sizing:border-box}",
        "h1{margin:0 0 12px;font-size:1.45rem}p{line-height:1.55;color:#c6cedb}",
        "label{display:block;margin:18px 0 8px;font-weight:600}",
        'input[type=password]{display:block;width:100%;box-sizing:border-box;margin-top:8px;padding:13px;border-radius:9px;border:1px solid #596477;background:#0f141d;color:#fff;font:inherit}',
        ".consent{display:flex;gap:10px;align-items:flex-start;font-weight:400;line-height:1.45}",
        "button{width:100%;margin-top:20px;padding:13px;border:0;border-radius:9px;background:#6b8cff;color:#0b1020;font:600 1rem system-ui;cursor:pointer}",
        ".small{font-size:.88rem;color:#9ca8ba}",
        "</style></head><body><main>",
        "<h1>Authorize Story Rewrite diagnostics</h1>",
        "<p>This connection lets your AI client start the predefined Chromium browser test and inspect its reports and screenshots on your Story Rewrite Render server.</p>",
        "<p>No arbitrary shell commands or custom URLs are permitted.</p>",
        '<form method="post" action="/oauth/authorize" autocomplete="off">',
        '<input type="hidden" name="flow" value="' + EscapeHtml(FlowId) + '">',
        "<label>Private MCP access key",
        '<input type="password" name="access_key" autocomplete="off" autocapitalize="none" spellcheck="false" required></label>',
        '<label class="consent"><input type="checkbox" name="approve" value="yes" required><span>I authorize this connection to run and inspect Story Rewrite Chromium diagnostics.</span></label>',
        '<button type="submit">Authorize connection</button></form>',
        '<p class="small">The key is checked by the Story Rewrite server and is not sent to the AI client as a tool credential.</p>',
        "</main></body></html>"
    ].join("\n");
}

function ErrorPageHtml(Message) {
    return [
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">",
        '<meta name="viewport" content="width=device-width,initial-scale=1">',
        "<title>Story Rewrite MCP authorization</title>",
        "<style>:root{color-scheme:dark;font:16px system-ui,sans-serif;background:#10131a;color:#eef2f8}",
        "body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;box-sizing:border-box}",
        "main{width:min(100%,460px);padding:28px;border:1px solid #343b49;border-radius:18px;background:#181e29;box-sizing:border-box}",
        "h1{margin:0 0 12px;font-size:1.45rem}p{line-height:1.55;color:#c6cedb}",
        ".error{padding:12px;border-radius:8px;background:#3a2025;color:#ffdce1}</style></head><body>",
        '<main><h1>Story Rewrite diagnostics</h1><p class="error">' + EscapeHtml(Message) + "</p></main>",
        "</body></html>"
    ].join("\n");
}

function RedirectWithError(Response, RedirectUri, State, ErrorCode, Description) {
    const Url = new URL(RedirectUri);
    Url.searchParams.set("error", ErrorCode);
    Url.searchParams.set("error_description", Description);
    Url.searchParams.set("state", String(State || ""));
    Url.searchParams.set("iss", ISSUER);
    Response.writeHead(302, {
        Location: Url.toString(),
        "Cache-Control": "no-store",
        "Set-Cookie": "story_rewrite_mcp_oauth_flow=; Path=/oauth; Max-Age=0; Secure; HttpOnly; SameSite=Lax"
    });
    Response.end();
}

async function RegisterClient(Request, Response) {
    const Now = Date.now();
    while (RegistrationTimes.length && Now - RegistrationTimes[0] > 60 * 60 * 1000) {
        RegistrationTimes.shift();
    }
    if (RegistrationTimes.length >= MAX_CLIENT_REGISTRATIONS_PER_HOUR) {
        return SendJson(Response, 429, { error: "too_many_requests" });
    }
    RegistrationTimes.push(Now);

    const BodyText = await ReadBody(Request, MAX_BODY_BYTES);
    let Body;
    try { Body = JSON.parse(BodyText); }
    catch { return SendJson(Response, 400, { error: "invalid_client_metadata" }); }

    const RedirectUris = Array.isArray(Body.redirect_uris)
        ? [...new Set(Body.redirect_uris.map(Value => String(Value)))].slice(0, 10)
        : [];
    if (!RedirectUris.length || !RedirectUris.every(AllowRedirectUri)) {
        return SendJson(Response, 400, {
            error: "invalid_redirect_uri",
            error_description: "Only approved ChatGPT or Claude connector callbacks or loopback URLs are permitted."
        });
    }

    const GrantTypes = Array.isArray(Body.grant_types) ? Body.grant_types.map(String) : [];
    const ResponseTypes = Array.isArray(Body.response_types) ? Body.response_types.map(String) : [];
    if (
        !GrantTypes.includes("authorization_code")
        || !ResponseTypes.includes("code")
        || GrantTypes.some(Value => !["authorization_code", "refresh_token"].includes(Value))
        || String(Body.token_endpoint_auth_method || "none") !== "none"
    ) {
        return SendJson(Response, 400, {
            error: "invalid_client_metadata",
            error_description: "This server supports authorization_code and refresh_token with PKCE public clients."
        });
    }

    const PoolValue = GetDatabase();
    if (!PoolValue) return SendJson(Response, 503, { error: "authorization_server_unavailable" });
    await EnsureSchema();

    const ClientId = "srmcp_client_" + crypto.randomBytes(32).toString("base64url");
    const ClientName = String(Body.client_name || "MCP client").replace(/\s+/g, " ").trim().slice(0, 120) || "MCP client";
    await PoolValue.query(
        "INSERT INTO story_rewrite_mcp_oauth_clients " +
        "(client_id, client_name, redirect_uris, grant_types, response_types, token_endpoint_auth_method) " +
        "VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::jsonb, 'none')",
        [ClientId, ClientName, JSON.stringify(RedirectUris), JSON.stringify(GrantTypes), JSON.stringify(ResponseTypes)]
    );

    SendJson(Response, 201, {
        client_id: ClientId,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: ClientName,
        redirect_uris: RedirectUris,
        grant_types: GrantTypes,
        response_types: ResponseTypes,
        token_endpoint_auth_method: "none"
    });
}

async function BeginAuthorization(Request, Response, Url) {
    const ClientId = String(Url.searchParams.get("client_id") || "");
    const RedirectUri = String(Url.searchParams.get("redirect_uri") || "");
    const State = String(Url.searchParams.get("state") || "");
    const Resource = String(Url.searchParams.get("resource") || "");
    const Scope = AllowedScopes(Url.searchParams.get("scope") || "chromium:read chromium:run offline_access");
    const Challenge = String(Url.searchParams.get("code_challenge") || "");
    const ChallengeMethod = String(Url.searchParams.get("code_challenge_method") || "");
    const PoolValue = GetDatabase();

    if (!PoolValue) return SendText(Response, 503, "MCP OAuth requires the configured PostgreSQL database.");
    await EnsureSchema();

    const ClientResult = await PoolValue.query(
        "SELECT client_name, redirect_uris FROM story_rewrite_mcp_oauth_clients WHERE client_id = $1 LIMIT 1",
        [ClientId]
    );
    if (!ClientResult.rowCount) return SendText(Response, 400, "Unknown OAuth client.");
    const RedirectUris = Array.isArray(ClientResult.rows[0].redirect_uris)
        ? ClientResult.rows[0].redirect_uris : [];
    if (!RedirectUris.includes(RedirectUri) || !AllowRedirectUri(RedirectUri)) {
        return SendText(Response, 400, "The redirect URI is not registered for this client.");
    }

    if (
        Url.searchParams.get("response_type") !== "code"
        || !State
        || State.length > 1024
        || Resource !== RESOURCE
        || !Scope
        || ChallengeMethod !== "S256"
        || !/^[A-Za-z0-9_-]{43}$/.test(Challenge)
    ) {
        return RedirectWithError(Response, RedirectUri, State, "invalid_request", "The authorization request is invalid.");
    }

    const FlowId = crypto.randomBytes(32).toString("base64url");
    const Now = Date.now();
    PrunePendingFlows();
    PendingFlows.set(FlowId, {
        clientId: ClientId,
        redirectUri: RedirectUri,
        state: State,
        resource: Resource,
        scope: Scope,
        codeChallenge: Challenge,
        createdAt: Now,
        attempts: 0,
        expiresAt: Now + AUTH_FLOW_LIFETIME_MS
    });

    SendHtml(Response, 200, AuthorizationPage(FlowId), {
        "Set-Cookie": "story_rewrite_mcp_oauth_flow=" + encodeURIComponent(FlowId) + "; Path=/oauth; Max-Age=600; Secure; HttpOnly; SameSite=Lax",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' "
            + new URL(RedirectUri).origin + "; base-uri 'none'; frame-ancestors 'none'"
    });
}

function IsAuthorizationFlowBound(Request, FlowId) {
    // Browser OAuth user agents can omit or rewrite Origin on a form POST.
    // Bind the POST to the server-created, high-entropy flow using the
    // Secure, HttpOnly, SameSite=Lax cookie set with the authorization page.
    return typeof FlowId === "string"
        && /^[A-Za-z0-9_-]{43}$/.test(FlowId)
        && ConstantTimeEqual(FlowId, ReadCookie(Request, "story_rewrite_mcp_oauth_flow"));
}

async function CompleteAuthorization(Request, Response) {
    const Form = await ReadForm(Request);
    const FlowId = String(Form.get("flow") || "");
    const Flow = PendingFlows.get(FlowId);

    if (!Flow || Flow.expiresAt <= Date.now() || !IsAuthorizationFlowBound(Request, FlowId)) {
        return SendText(Response, 400, "Authorization form could not be verified. Open a fresh authorization page and try again.");
    }

    Flow.attempts = Number(Flow.attempts || 0) + 1;
    if (Flow.attempts > MAX_AUTH_ATTEMPTS_PER_FLOW) {
        PendingFlows.delete(FlowId);
        return SendText(Response, 429, "Too many authorization attempts. Start a new connection.");
    }

    const ExpectedSecret = GetBootstrapSecret();
    const SuppliedSecret = String(Form.get("access_key") || "");
    if (!ExpectedSecret || !ConstantTimeEqual(ExpectedSecret, SuppliedSecret)) {
        return SendHtml(Response, 401, ErrorPageHtml("The access key was not accepted."), {
            "Set-Cookie": "story_rewrite_mcp_oauth_flow=" + encodeURIComponent(FlowId) + "; Path=/oauth; Max-Age=600; Secure; HttpOnly; SameSite=Lax"
        });
    }

    if (Form.get("approve") !== "yes") {
        PendingFlows.delete(FlowId);
        return RedirectWithError(Response, Flow.redirectUri, Flow.state, "access_denied", "Authorization was not approved.");
    }

    const Code = crypto.randomBytes(32).toString("base64url");
    const PoolValue = GetDatabase();
    await EnsureSchema();
    await PoolValue.query(
        "INSERT INTO story_rewrite_mcp_oauth_codes " +
        "(code_hash, client_id, redirect_uri, code_challenge, resource, scope, expires_at) " +
        "VALUES ($1, $2, $3, $4, $5, $6, NOW() + ($7 * INTERVAL '1 second'))",
        [HashValue(Code), Flow.clientId, Flow.redirectUri, Flow.codeChallenge, Flow.resource, Flow.scope, AUTH_CODE_LIFETIME_SECONDS]
    );
    PendingFlows.delete(FlowId);

    const Redirect = new URL(Flow.redirectUri);
    Redirect.searchParams.set("code", Code);
    Redirect.searchParams.set("state", Flow.state);
    Redirect.searchParams.set("iss", ISSUER);
    Response.writeHead(302, {
        Location: Redirect.toString(),
        "Cache-Control": "no-store",
        "Set-Cookie": "story_rewrite_mcp_oauth_flow=; Path=/oauth; Max-Age=0; Secure; HttpOnly; SameSite=Lax"
    });
    Response.end();
}

function IsValidVerifier(Value) {
    return typeof Value === "string"
        && Value.length >= 43
        && Value.length <= 128
        && /^[A-Za-z0-9._~-]+$/.test(Value);
}

async function CreateTokens(Client, ClientId, Resource, Scope, Subject = "story-rewrite-owner") {
    await Client.query("DELETE FROM story_rewrite_mcp_oauth_codes WHERE expires_at <= NOW()");
    await Client.query(
        "DELETE FROM story_rewrite_mcp_oauth_tokens WHERE expires_at <= NOW() OR revoked_at < NOW() - INTERVAL '1 day'"
    );

    const AccessToken = "srmcp_at_" + crypto.randomBytes(32).toString("base64url");
    const RefreshToken = "srmcp_rt_" + crypto.randomBytes(48).toString("base64url");
    await Client.query(
        "INSERT INTO story_rewrite_mcp_oauth_tokens " +
        "(token_hash, token_type, client_id, resource, scope, subject, expires_at) " +
        "VALUES " +
        "($1, 'access', $2, $3, $4, $5, NOW() + ($6 * INTERVAL '1 second')), " +
        "($7, 'refresh', $2, $3, $4, $5, NOW() + ($8 * INTERVAL '1 day'))",
        [
            HashValue(AccessToken), ClientId, Resource, Scope, Subject,
            ACCESS_TOKEN_LIFETIME_SECONDS, HashValue(RefreshToken), REFRESH_TOKEN_LIFETIME_DAYS
        ]
    );

    return {
        access_token: AccessToken,
        token_type: "Bearer",
        expires_in: ACCESS_TOKEN_LIFETIME_SECONDS,
        refresh_token: RefreshToken,
        scope: Scope
    };
}

async function TokenRequest(Request, Response) {
    const Form = await ReadForm(Request);
    const GrantType = String(Form.get("grant_type") || "");
    const ClientId = String(Form.get("client_id") || "");
    const Resource = String(Form.get("resource") || "");
    const PoolValue = GetDatabase();

    if (!PoolValue) return SendJson(Response, 503, { error: "authorization_server_unavailable" });
    await EnsureSchema();

    if (GrantType === "authorization_code") {
        const Code = String(Form.get("code") || "");
        const RedirectUri = String(Form.get("redirect_uri") || "");
        const Verifier = String(Form.get("code_verifier") || "");
        if (!Code || !IsValidVerifier(Verifier) || Resource !== RESOURCE) {
            return SendJson(Response, 400, { error: "invalid_grant" });
        }

        const Client = await PoolValue.connect();
        try {
            await Client.query("BEGIN");
            const Result = await Client.query(
                "SELECT client_id, redirect_uri, code_challenge, resource, scope " +
                "FROM story_rewrite_mcp_oauth_codes WHERE code_hash = $1 AND expires_at > NOW() FOR UPDATE",
                [HashValue(Code)]
            );
            if (!Result.rowCount) {
                await Client.query("ROLLBACK");
                return SendJson(Response, 400, { error: "invalid_grant" });
            }
            const AuthCode = Result.rows[0];
            const ActualChallenge = crypto.createHash("sha256").update(Verifier).digest("base64url");
            const Valid = AuthCode.client_id === ClientId
                && AuthCode.redirect_uri === RedirectUri
                && AuthCode.resource === Resource
                && ConstantTimeEqual(AuthCode.code_challenge, ActualChallenge);
            if (!Valid) {
                await Client.query("ROLLBACK");
                return SendJson(Response, 400, { error: "invalid_grant" });
            }

            await Client.query("DELETE FROM story_rewrite_mcp_oauth_codes WHERE code_hash = $1", [HashValue(Code)]);
            const Tokens = await CreateTokens(Client, ClientId, Resource, AuthCode.scope);
            await Client.query("COMMIT");
            return SendJson(Response, 200, Tokens);
        } catch (Error) {
            await Client.query("ROLLBACK").catch(() => {});
            throw Error;
        } finally {
            Client.release();
        }
    }

    if (GrantType === "refresh_token") {
        const RefreshToken = String(Form.get("refresh_token") || "");
        if (!RefreshToken || Resource !== RESOURCE) {
            return SendJson(Response, 400, { error: "invalid_grant" });
        }

        const Client = await PoolValue.connect();
        try {
            await Client.query("BEGIN");
            const Result = await Client.query(
                "SELECT client_id, resource, scope, subject FROM story_rewrite_mcp_oauth_tokens " +
                "WHERE token_hash = $1 AND token_type = 'refresh' " +
                "AND revoked_at IS NULL AND expires_at > NOW() FOR UPDATE",
                [HashValue(RefreshToken)]
            );
            if (!Result.rowCount || Result.rows[0].client_id !== ClientId || Result.rows[0].resource !== Resource) {
                await Client.query("ROLLBACK");
                return SendJson(Response, 400, { error: "invalid_grant" });
            }

            await Client.query(
                "UPDATE story_rewrite_mcp_oauth_tokens SET revoked_at = NOW() WHERE token_hash = $1",
                [HashValue(RefreshToken)]
            );
            const Tokens = await CreateTokens(
                Client, ClientId, Resource, Result.rows[0].scope, Result.rows[0].subject
            );
            await Client.query("COMMIT");
            return SendJson(Response, 200, Tokens);
        } catch (Error) {
            await Client.query("ROLLBACK").catch(() => {});
            throw Error;
        } finally {
            Client.release();
        }
    }

    return SendJson(Response, 400, { error: "unsupported_grant_type" });
}

async function RevokeToken(Request, Response) {
    const Form = await ReadForm(Request);
    const Token = String(Form.get("token") || "");
    if (!Token) return SendJson(Response, 200, {});
    const PoolValue = GetDatabase();
    if (!PoolValue) return SendJson(Response, 503, { error: "authorization_server_unavailable" });
    await EnsureSchema();
    await PoolValue.query(
        "UPDATE story_rewrite_mcp_oauth_tokens SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL",
        [HashValue(Token)]
    );
    return SendJson(Response, 200, {});
}

async function ValidateAccessToken(Token) {
    if (!Token) return null;
    const PoolValue = GetDatabase();
    if (!PoolValue) return null;
    await EnsureSchema();
    const Result = await PoolValue.query(
        "SELECT subject, resource, scope, client_id, expires_at " +
        "FROM story_rewrite_mcp_oauth_tokens WHERE token_hash = $1 " +
        "AND token_type = 'access' AND revoked_at IS NULL AND expires_at > NOW() LIMIT 1",
        [HashValue(Token)]
    );
    if (!Result.rowCount || Result.rows[0].resource !== RESOURCE) return null;
    return {
        subject: Result.rows[0].subject,
        resource: Result.rows[0].resource,
        scope: Result.rows[0].scope,
        clientId: Result.rows[0].client_id,
        expiresAt: new Date(Result.rows[0].expires_at).toISOString()
    };
}

async function HandleOAuthRequest(Request, Response, RequestPath, Url) {
    try {
        const Method = String(Request.method || "GET");

    if (RequestPath === "/.well-known/oauth-protected-resource" && Method === "GET") {
        SendJson(Response, 200, {
            resource: RESOURCE,
            authorization_servers: [ISSUER],
            scopes_supported: ["chromium:read", "chromium:run", "offline_access"],
            bearer_methods_supported: ["header"],
            resource_documentation: "https://www.storyrewritegame.com"
        });
        return true;
    }

    if (RequestPath === "/.well-known/oauth-authorization-server" && Method === "GET") {
        SendJson(Response, 200, {
            issuer: ISSUER,
            authorization_response_iss_parameter_supported: true,
            authorization_endpoint: ISSUER + "/oauth/authorize",
            token_endpoint: ISSUER + "/oauth/token",
            registration_endpoint: ISSUER + "/oauth/register",
            revocation_endpoint: ISSUER + "/oauth/revoke",
            response_types_supported: ["code"],
            grant_types_supported: ["authorization_code", "refresh_token"],
            token_endpoint_auth_methods_supported: ["none"],
            code_challenge_methods_supported: ["S256"],
            scopes_supported: ["chromium:read", "chromium:run", "offline_access"],
            client_id_metadata_document_supported: false
        });
        return true;
    }

    if (RequestPath === "/oauth/register" && Method === "POST") {
        await RegisterClient(Request, Response);
        return true;
    }
    if (RequestPath === "/oauth/authorize" && Method === "GET") {
        await BeginAuthorization(Request, Response, Url);
        return true;
    }
    if (RequestPath === "/oauth/authorize" && Method === "POST") {
        await CompleteAuthorization(Request, Response);
        return true;
    }
    if (RequestPath === "/oauth/token" && Method === "POST") {
        await TokenRequest(Request, Response);
        return true;
    }
    if (RequestPath === "/oauth/revoke" && Method === "POST") {
        await RevokeToken(Request, Response);
        return true;
    }
    if (RequestPath.startsWith("/oauth/")) {
        SendText(Response, 404, "OAuth route not found.");
        return true;
    }
        return false;
    } catch (Error) {
        console.error("[StoryRewriteOAuth] Request failed:", String(Error?.message || "Unknown error").slice(0, 180));
        if (!Response.headersSent) {
            SendJson(Response, 503, { error: "authorization_server_temporarily_unavailable" });
        } else if (!Response.writableEnded) {
            Response.end();
        }
        return true;
    }
}

module.exports = {
    HandleOAuthRequest,
    ValidateAccessToken,
    IsAuthorizationFlowBound,
    Resource: RESOURCE,
    ProtectedResourceMetadata: PROTECTED_RESOURCE_METADATA
};
