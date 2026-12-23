"use strict";

const path = require("path");
const Module = require("module");

const OriginalCompile = Module.prototype._compile;
const TargetGeneratedServer = path.resolve(__dirname, "server-v8.js");
let MemoryCredentialAuthApplied = false;

Module.prototype._compile = function(Content, Filename) {
    if (Filename && path.resolve(Filename) === TargetGeneratedServer) {
        let Source = String(Content);

        const VersionAnchor = "const BackendVersion = 74;";
        if (Source.split(VersionAnchor).length !== 2) {
            throw new Error("server-v30 auth patch failed: expected backend version 74 exactly once.");
        }
        Source = Source.replace(VersionAnchor, "const BackendVersion = 75;");

        const Helpers = String.raw`
const StoryCredentialIdleDays = 30;
const StoryCredentialAbsoluteDays = 90;
let StoryCredentialSchemaPromise = null;

function HashStoryOpaqueCredential(Kind, Token) {
    return crypto.createHmac("sha256", SessionSecret)
        .update("story-rewrite-opaque-credential-v1:")
        .update(String(Kind || ""))
        .update(":")
        .update(String(Token || ""))
        .digest("hex");
}

async function EnsureStoryCredentialSchema() {
    if (!Database) throw new Error("The account database is unavailable.");
    if (!StoryCredentialSchemaPromise) {
        StoryCredentialSchemaPromise = (async () => {
            await EnsureAccountIdentitySchema();
            await Database.query(
                "CREATE TABLE IF NOT EXISTS story_rewrite_auth_sessions (" +
                "session_id UUID PRIMARY KEY," +
                "account_id UUID NOT NULL," +
                "username_key TEXT NOT NULL," +
                "session_token_hash CHAR(64) NOT NULL UNIQUE," +
                "bearer_token_hash CHAR(64) NOT NULL UNIQUE," +
                "scopes JSONB NOT NULL DEFAULT '[\"profile.read\",\"session.read\",\"game.save.read\",\"game.save.write\",\"chat.read\",\"chat.write\",\"multiplayer.connect\"]'::jsonb," +
                "created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()," +
                "last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()," +
                "expires_at TIMESTAMPTZ NOT NULL," +
                "absolute_expires_at TIMESTAMPTZ NOT NULL," +
                "revoked_at TIMESTAMPTZ" +
                ")"
            );
            await Database.query(
                "CREATE INDEX IF NOT EXISTS story_rewrite_auth_sessions_account_idx " +
                "ON story_rewrite_auth_sessions (account_id, created_at DESC)"
            );
            await Database.query(
                "CREATE INDEX IF NOT EXISTS story_rewrite_auth_sessions_expiry_idx " +
                "ON story_rewrite_auth_sessions (expires_at, absolute_expires_at)"
            );
        })().catch(Error => {
            StoryCredentialSchemaPromise = null;
            throw Error;
        });
    }
    return StoryCredentialSchemaPromise;
}

async function IssueStoryAuthCredentials(Account) {
    if (!Account?.accountId || !Account?.username) throw new Error("A valid account is required.");
    await EnsureStoryCredentialSchema();

    const SessionId = crypto.randomUUID();
    const SessionToken = "srs_" + crypto.randomBytes(48).toString("base64url");
    const BearerToken = "srb_" + crypto.randomBytes(48).toString("base64url");
    const ExpiresAt = new Date(Date.now() + StoryCredentialIdleDays * 24 * 60 * 60 * 1000);
    const AbsoluteExpiresAt = new Date(Date.now() + StoryCredentialAbsoluteDays * 24 * 60 * 60 * 1000);

    await Database.query(
        "INSERT INTO story_rewrite_auth_sessions " +
        "(session_id, account_id, username_key, session_token_hash, bearer_token_hash, created_at, last_seen_at, expires_at, absolute_expires_at) " +
        "VALUES ($1, $2, $3, $4, $5, NOW(), NOW(), $6, $7)",
        [
            SessionId,
            String(Account.accountId),
            UsernameKey(Account.username),
            HashStoryOpaqueCredential("session", SessionToken),
            HashStoryOpaqueCredential("bearer", BearerToken),
            ExpiresAt,
            AbsoluteExpiresAt
        ]
    );

    return {
        sessionToken: SessionToken,
        bearerToken: BearerToken,
        sessionId: SessionId,
        expiresAt: ExpiresAt.toISOString(),
        absoluteExpiresAt: AbsoluteExpiresAt.toISOString()
    };
}

function ReadStoryAuthPair(Request) {
    const SessionToken = String(Request.headers["x-story-session"] || "").trim();
    const Authorization = String(Request.headers.authorization || "");
    const BearerToken = Authorization.startsWith("Bearer ") ? Authorization.slice(7).trim() : "";
    if (
        !SessionToken.startsWith("srs_") ||
        !BearerToken.startsWith("srb_") ||
        SessionToken.length > 160 ||
        BearerToken.length > 160
    ) return null;
    return { sessionToken: SessionToken, bearerToken: BearerToken };
}

async function GetStoryAccountByCredentials(SessionToken, BearerToken) {
    const SessionValue = String(SessionToken || "");
    const BearerValue = String(BearerToken || "");
    if (
        !SessionValue.startsWith("srs_") ||
        !BearerValue.startsWith("srb_") ||
        SessionValue.length > 160 ||
        BearerValue.length > 160 ||
        !Database
    ) return null;

    await EnsureStoryCredentialSchema();
    const Result = await Database.query(
        "WITH valid_session AS (" +
        " UPDATE story_rewrite_auth_sessions " +
        " SET last_seen_at = NOW(), expires_at = LEAST(NOW() + ($3::integer * INTERVAL '1 day'), absolute_expires_at) " +
        " WHERE session_token_hash = $1 AND bearer_token_hash = $2 " +
        " AND revoked_at IS NULL AND expires_at > NOW() AND absolute_expires_at > NOW() " +
        " RETURNING session_id, account_id, username_key, session_token_hash, bearer_token_hash" +
        ") " +
        "SELECT account.account_id, account.username_key, account.username, account.password_hash, account.save_data, account.created_at, " +
        "valid_session.session_id, valid_session.session_token_hash, valid_session.bearer_token_hash " +
        "FROM accounts AS account INNER JOIN valid_session ON valid_session.account_id = account.account_id " +
        "WHERE account.username_key = valid_session.username_key AND account.deleted_at IS NULL LIMIT 1",
        [
            HashStoryOpaqueCredential("session", SessionValue),
            HashStoryOpaqueCredential("bearer", BearerValue),
            StoryCredentialIdleDays
        ]
    );

    if (!Result.rowCount) return null;
    const Row = Result.rows[0];
    return {
        account: {
            accountId: String(Row.account_id),
            usernameKey: Row.username_key,
            username: Row.username,
            passwordHash: Row.password_hash,
            save: NormalizeSave(Row.save_data),
            createdAt: Row.created_at instanceof Date ? Row.created_at.toISOString() : Row.created_at
        },
        sessionId: String(Row.session_id),
        sessionTokenHash: String(Row.session_token_hash),
        bearerTokenHash: String(Row.bearer_token_hash)
    };
}

async function GetStoryAccountFromRequest(Request) {
    const Pair = ReadStoryAuthPair(Request);
    if (!Pair) return null;
    return GetStoryAccountByCredentials(Pair.sessionToken, Pair.bearerToken);
}

async function RevokeStoryAuthSession(SessionId, SessionTokenHash, BearerTokenHash) {
    await EnsureStoryCredentialSchema();
    const Result = await Database.query(
        "UPDATE story_rewrite_auth_sessions SET revoked_at = COALESCE(revoked_at, NOW()) " +
        "WHERE session_id = $1 AND session_token_hash = $2 AND bearer_token_hash = $3 AND revoked_at IS NULL",
        [SessionId, SessionTokenHash, BearerTokenHash]
    );
    return Number(Result.rowCount || 0) > 0;
}
`;

        const ApiAnchor = "async function HandleApi(Request, Response, RequestPath, Origin) {";
        if (Source.split(ApiAnchor).length !== 2) throw new Error("server-v30 auth patch failed: API handler anchor.");
        Source = Source.replace(ApiAnchor, Helpers + "\n\n" + ApiAnchor);

        const ApiEntryAnchor = [
            "async function HandleApi(Request, Response, RequestPath, Origin) {",
            "    if (!IsAllowedOrigin(Origin)) return SendJson(Response, 403, { error: \"Origin not allowed.\" }, Origin);",
            "    if (Request.method === \"OPTIONS\") return SendJson(Response, 204, {}, Origin);"
        ].join("\n");
        const ApiEntryReplacement = ApiEntryAnchor +
            "\n    if (RequestPath === \"/api/session/migrate\") return SendJson(Response, 410, { error: \"Legacy token migration is disabled. Please sign in again.\" }, Origin);";
        if (Source.split(ApiEntryAnchor).length !== 2) throw new Error("server-v30 auth patch failed: API entry anchor.");
        Source = Source.replace(ApiEntryAnchor, ApiEntryReplacement);

        const RegisterStart = '    if (RequestPath === "/api/register" && Request.method === "POST") {';
        const LoginStart = '    if (RequestPath === "/api/login" && Request.method === "POST") {';
        const RegisterStartIndex = Source.indexOf(RegisterStart);
        const LoginStartIndex = Source.indexOf(LoginStart, RegisterStartIndex + RegisterStart.length);
        if (RegisterStartIndex < 0 || LoginStartIndex <= RegisterStartIndex) throw new Error("server-v30 auth patch failed: registration route boundaries.");
        const RegisterRoute = String.raw`    if (RequestPath === "/api/register" && Request.method === "POST") {
        try {
            const Body = await ReadJson(Request);
            const Username = NormalizeUsername(Body.username);
            if (!ValidateUsername(Username)) return SendJson(Response, 400, { error: "Username must be 3-20 letters, numbers, or underscores." }, Origin);
            if (!ValidatePassword(Body.password)) return SendJson(Response, 400, { error: "Password must be 8-128 characters." }, Origin);
            if (await GetAccountByUsername(Username)) return SendJson(Response, 409, { error: "That username already exists." }, Origin);
            if (!await ConsumeRegistrationTicket(Body.registrationTicket, Request, Username)) {
                return SendJson(Response, 428, {
                    error: "Please verify again before creating your account.",
                    challengeRequired: true
                }, Origin);
            }

            const Account = await CreateAccount(Username, Body.password);
            const Credentials = await IssueStoryAuthCredentials(Account);
            return SendJson(Response, 201, {
                sessionToken: Credentials.sessionToken,
                bearerToken: Credentials.bearerToken,
                expiresAt: Credentials.expiresAt,
                absoluteExpiresAt: Credentials.absoluteExpiresAt,
                profile: PublicProfile(Account),
                save: Account.save
            }, Origin);
        } catch (Error) {
            if (Error?.code === "23505") return SendJson(Response, 409, { error: "That username already exists." }, Origin);
            console.error("Register failed", Error);
            return SendJson(Response, 500, { error: "Could not create the account." }, Origin);
        }
    }

`;
        Source = Source.slice(0, RegisterStartIndex) + RegisterRoute + Source.slice(LoginStartIndex);

        const OldLoginSuccess = [
            "            Account.save = NormalizeSave(Account.save);",
            "            await SaveAccount(Account);",
            "            const StoryIssuedToken = CreateToken(Account.username, Account.accountId);",
            "            await StoreStoryAuthSession(Account.username, StoryIssuedToken);",
            "            SetStorySessionCookie(Response, StoryIssuedToken);",
            "            return SendJson(Response, 200, { profile: PublicProfile(Account), save: Account.save }, Origin);"
        ].join("\n");
        const NewLoginSuccess = [
            "            Account.save = NormalizeSave(Account.save);",
            "            await SaveAccount(Account);",
            "            const Credentials = await IssueStoryAuthCredentials(Account);",
            "            return SendJson(Response, 200, {",
            "                sessionToken: Credentials.sessionToken,",
            "                bearerToken: Credentials.bearerToken,",
            "                expiresAt: Credentials.expiresAt,",
            "                absoluteExpiresAt: Credentials.absoluteExpiresAt,",
            "                profile: PublicProfile(Account),",
            "                save: Account.save",
            "            }, Origin);"
        ].join("\n");
        if (Source.split(OldLoginSuccess).length !== 2) throw new Error("server-v30 auth patch failed: secure login success block.");
        Source = Source.replace(OldLoginSuccess, NewLoginSuccess);

        const AuthGateStart = [
            "    let Account;",
            "    try {",
            "        Account = await GetAccountByToken(GetBearerToken(Request));"
        ].join("\n");
        const AuthGateIndex = Source.indexOf(AuthGateStart);
        const AuthGateEndAnchor = "    Account.save = NormalizeSave(Account.save);";
        const AuthGateEndIndex = Source.indexOf(AuthGateEndAnchor, AuthGateIndex);
        if (AuthGateIndex < 0 || AuthGateEndIndex <= AuthGateIndex) throw new Error("server-v30 auth patch failed: authenticated API gate boundaries.");
        const AuthGateReplacement = String.raw`    let Account;
    let StoryAuthContext = null;
    try {
        StoryAuthContext = await GetStoryAccountFromRequest(Request);
        Account = StoryAuthContext?.account || null;
    } catch (Error) {
        console.error("Authenticated account lookup failed", Error);
        return SendJson(Response, 503, { error: "Account database unavailable." }, Origin);
    }

    if (!Account || !StoryAuthContext) return SendJson(Response, 401, { error: "Sign in required." }, Origin);

    if (RequestPath === "/api/session" && Request.method === "DELETE") {
        try {
            const Revoked = await RevokeStoryAuthSession(
                StoryAuthContext.sessionId,
                StoryAuthContext.sessionTokenHash,
                StoryAuthContext.bearerTokenHash
            );
            for (const ConnectedSocket of Io.sockets.sockets.values()) {
                if (String(ConnectedSocket.data?.sessionId || "") === StoryAuthContext.sessionId) {
                    ConnectedSocket.disconnect(true);
                }
            }
            return SendJson(Response, 200, { ok: true, revoked: Revoked }, Origin);
        } catch (Error) {
            console.error("Session revocation failed", Error);
            return SendJson(Response, 503, { error: "Could not revoke this session." }, Origin);
        }
    }

    Account.save = NormalizeSave(Account.save);`;
        Source = Source.slice(0, AuthGateIndex) + AuthGateReplacement + Source.slice(AuthGateEndIndex + AuthGateEndAnchor.length);

        const SocketMiddlewareStart = "Io.use(async (Socket, Next) => {";
        const SocketMiddlewareEnd = "\n});";
        const SocketMiddlewareStartIndex = Source.indexOf(SocketMiddlewareStart);
        const SocketMiddlewareEndIndex = Source.indexOf(SocketMiddlewareEnd, SocketMiddlewareStartIndex);
        if (
            SocketMiddlewareStartIndex < 0 ||
            SocketMiddlewareEndIndex <= SocketMiddlewareStartIndex ||
            Source.indexOf(SocketMiddlewareStart, SocketMiddlewareStartIndex + SocketMiddlewareStart.length) >= 0
        ) {
            throw new Error("server-v30 auth patch failed: Socket.IO middleware boundaries.");
        }
        const SocketAuthReplacement = [
            "Io.use(async (Socket, Next) => {",
            "    try {",
            "        if (!Database) return Next(new Error(\"DATABASE_UNAVAILABLE\"));",
            "        const Auth = await GetStoryAccountByCredentials(",
            "            Socket.handshake.auth?.sessionToken,",
            "            Socket.handshake.auth?.bearerToken",
            "        );",
            "        if (!Auth?.account) return Next(new Error(\"AUTH_REQUIRED\"));",
            "        Socket.data.username = Auth.account.username;",
            "        Socket.data.sessionId = Auth.sessionId;",
            "        Socket.data.sessionTokenHash = Auth.sessionTokenHash;",
            "        Socket.data.bearerTokenHash = Auth.bearerTokenHash;",
            "        Socket.data.chatTimes = [];",
            "        Next();",
            "    } catch (Error) {",
            "        console.error(\"Socket authentication failed\", Error);",
            "        Next(new Error(\"DATABASE_UNAVAILABLE\"));",
            "    }",
            "});"
        ].join("\n");
        Source = Source.slice(0, SocketMiddlewareStartIndex)
            + SocketAuthReplacement
            + Source.slice(SocketMiddlewareEndIndex + SocketMiddlewareEnd.length);

        const OldSocketGuardQuery = [
            '                        "WITH valid_session AS (" +',
            '                        " SELECT session.username_key FROM accounts AS account " +',
            '                        " INNER JOIN story_rewrite_sessions AS session ON session.username_key = account.username_key " +',
            '                        " WHERE account.username_key = $1 AND account.deleted_at IS NULL " +',
            '                        " AND session.token_hash = $2 AND session.expires_at > NOW() AND session.absolute_expires_at > NOW()" +',
            '                        "), touch_session AS (" +',
            '                        " UPDATE story_rewrite_sessions AS session " +',
            '                        " SET last_seen_at = NOW(), expires_at = LEAST(NOW() + (30 * INTERVAL \'1 day\'), session.absolute_expires_at) " +',
            '                        " FROM valid_session WHERE session.username_key = valid_session.username_key " +',
            '                        " AND session.last_seen_at < NOW() - INTERVAL \'5 minutes\' RETURNING session.username_key" +',
            '                        ") SELECT username_key FROM valid_session LIMIT 1",',
            '                        [UsernameKey(Socket.data?.username || ""), String(Socket.data?.sessionTokenHash || "")]'
        ].join("\n");
        const NewSocketGuardQuery = [
            '                        "WITH valid_session AS (" +',
            '                        " SELECT session.session_id FROM story_rewrite_auth_sessions AS session " +',
            '                        " INNER JOIN accounts AS account ON account.account_id = session.account_id " +',
            '                        " WHERE account.username_key = $1 AND account.deleted_at IS NULL AND session.session_id = $2::uuid " +',
            '                        " AND session.session_token_hash = $3 AND session.bearer_token_hash = $4 " +',
            '                        " AND session.revoked_at IS NULL AND session.expires_at > NOW() AND session.absolute_expires_at > NOW()" +',
            '                        "), touch_session AS (" +',
            '                        " UPDATE story_rewrite_auth_sessions AS session " +',
            '                        " SET last_seen_at = NOW(), expires_at = LEAST(NOW() + (30 * INTERVAL \'1 day\'), session.absolute_expires_at) " +',
            '                        " FROM valid_session WHERE session.session_id = valid_session.session_id " +',
            '                        " AND session.last_seen_at < NOW() - INTERVAL \'5 minutes\' RETURNING session.session_id" +',
            '                        ") SELECT session_id FROM valid_session LIMIT 1",',
            '                        [UsernameKey(Socket.data?.username || ""), String(Socket.data?.sessionId || ""), String(Socket.data?.sessionTokenHash || ""), String(Socket.data?.bearerTokenHash || "")]'
        ].join("\n");
        if (Source.split(OldSocketGuardQuery).length !== 2) throw new Error("server-v30 auth patch failed: live Socket.IO session-validation guard.");
        Source = Source.replace(OldSocketGuardQuery, NewSocketGuardQuery);

        const OldCorsHeaders = '"Access-Control-Allow-Headers": "Content-Type, Authorization",';
        if (Source.split(OldCorsHeaders).length !== 2) throw new Error("server-v30 auth patch failed: API CORS allowed-header anchor.");
        Source = Source.replace(OldCorsHeaders, '"Access-Control-Allow-Headers": "Content-Type, Authorization, X-Story-Session",');

        const LegacySessionCleanup = 'await Database.query("DELETE FROM story_rewrite_sessions WHERE username_key = $1", [UsernameKey(Account.username)]);';
        if (Source.split(LegacySessionCleanup).length === 2) {
            Source = Source.replace(
                LegacySessionCleanup,
                LegacySessionCleanup + '\n            await Database.query("DELETE FROM story_rewrite_auth_sessions WHERE account_id = $1", [Account.accountId]);'
            );
        }

        MemoryCredentialAuthApplied = true;
        return OriginalCompile.call(this, Source, Filename);
    }

    return OriginalCompile.call(this, Content, Filename);
};

try {
    require("./server-v29.js");
} finally {
    Module.prototype._compile = OriginalCompile;
}

if (!MemoryCredentialAuthApplied) throw new Error("server-v30 memory credential authentication patch did not attach.");
