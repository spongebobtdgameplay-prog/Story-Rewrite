"use strict";

const path = require("path");
const Module = require("module");

const OriginalCompile = Module.prototype._compile;
const TargetGeneratedServer = path.resolve(__dirname, "server-v8.js");
let JwtSessionPatchApplied = false;

Module.prototype._compile = function(Content, Filename) {
    if (Filename && path.resolve(Filename) === TargetGeneratedServer) {
        let Source = String(Content);

        const VersionAnchor = "const BackendVersion = 65;";
        if (Source.split(VersionAnchor).length !== 2) {
            throw new Error("server-v24 JWT patch failed: expected backend version 65 exactly once.");
        }
        Source = Source.replace(VersionAnchor, "const BackendVersion = 67;");

        const TokenFunctionsAnchor = [
            "function CreateToken(Username) {",
            "    const Payload = Buffer.from(JSON.stringify({",
            "        username: Username,",
            "        expiresAt: Date.now() + 1000 * 60 * 60 * 24 * 30,",
            "        nonce: crypto.randomBytes(12).toString(\"hex\")",
            "    })).toString(\"base64url\");",
            "    const Signature = crypto.createHmac(\"sha256\", SessionSecret).update(Payload).digest(\"base64url\");",
            "    return " + String.fromCharCode(96) + "$" + "{Payload}." + "$" + "{Signature}" + String.fromCharCode(96) + ";",
            "}",
            "",
            "function VerifyToken(Token) {",
            "    try {",
            "        if (typeof Token !== \"string\" || !Token.includes(\".\")) return null;",
            "        const [Payload, Signature] = Token.split(\".\");",
            "        const Expected = crypto.createHmac(\"sha256\", SessionSecret).update(Payload).digest(\"base64url\");",
            "        const SignatureBuffer = Buffer.from(Signature);",
            "        const ExpectedBuffer = Buffer.from(Expected);",
            "        if (SignatureBuffer.length !== ExpectedBuffer.length) return null;",
            "        if (!crypto.timingSafeEqual(SignatureBuffer, ExpectedBuffer)) return null;",
            "        const Parsed = JSON.parse(Buffer.from(Payload, \"base64url\").toString(\"utf8\"));",
            "        if (!Parsed.username || Number(Parsed.expiresAt || 0) < Date.now()) return null;",
            "        return NormalizeUsername(Parsed.username);",
            "    } catch {",
            "        return null;",
            "    }",
            "}"
        ].join("\n");

        const RegistrationTokenCall = "const StoryIssuedToken = CreateToken(Username);";
        if (Source.split(RegistrationTokenCall).length !== 2) {
            throw new Error("server-v24 JWT patch failed: registration token call site.");
        }
        Source = Source.replace(RegistrationTokenCall, "const StoryIssuedToken = CreateToken(Username, Account.accountId);");

        const LoginTokenCall = "CreateToken(Account.username)";
        if (Source.split(LoginTokenCall).length !== 2) {
            throw new Error("server-v24 JWT patch failed: login token call site.");
        }
        Source = Source.replace(LoginTokenCall, "CreateToken(Account.username, Account.accountId)");

        const LegacyMigrationTokenCall = "CreateToken(LegacyAccount.username)";
        if (Source.split(LegacyMigrationTokenCall).length !== 2) {
            throw new Error("server-v24 JWT patch failed: legacy migration token call site.");
        }
        Source = Source.replace(LegacyMigrationTokenCall, "CreateToken(LegacyAccount.username, LegacyAccount.accountId)");

        const TokenFunctionsReplacement = [
            "function CreateToken(Username, AccountId) {",
            "    const Normalized = NormalizeUsername(Username);",
            "    if (!Normalized) throw new Error(\"Cannot create a session token without a username.\");",
            "",
            "    const IssuedAt = Math.floor(Date.now() / 1000);",
            "    const ExpiresAt = IssuedAt + 60 * 60 * 24 * 90;",
            "    const ExpiresAtMs = ExpiresAt * 1000;",
            "    const SessionId = crypto.randomBytes(16).toString(\"hex\");",
            "    const Nonce = crypto.randomBytes(12).toString(\"hex\");",
            "    const TokenId = crypto.randomBytes(24).toString(\"base64url\");",
            "    const UserKey = UsernameKey(Normalized);",
            "    const UserId = String(AccountId || \"\").trim();",
            "    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(UserId)) throw new Error(\"A permanent account ID is required to issue a session token.\");",
            "",
            "    const Header = { alg: \"HS256\", typ: \"JWT\", kid: \"srw-session-v1\" };",
            "    const Claims = {",
            "        // Legacy top-level fields are retained for Story Rewrite's session store.",
            "        username: Normalized,",
            "        expiresAt: ExpiresAtMs,",
            "        nonce: Nonce,",
            "        \"https://storyrewritegame.com/auth\": {",
            "            user_id: UserId,",
            "            account_user_id: UserId,",
            "            account_id: UserId,",
            "            amr: [\"pwd\"],",
            "            auth_method: \"password\",",
            "            session_id: SessionId,",
            "            token_use: \"session\",",
            "            token_version: 1",
            "        },",
            "        \"https://storyrewritegame.com/profile\": { username: Normalized },",
            "        auth_time: IssuedAt,",
            "        session_id: SessionId,",
            "        iss: \"https://storyrewritegame.com\",",
            "        sub: UserId,",
            "        aud: [\"https://storyrewritegame.com/api\"],",
            "        client_id: \"storyrewrite_web\",",
            "        scp: [",
            "            \"profile.read\",",
            "            \"session.read\",",
            "            \"game.save.read\",",
            "            \"game.save.write\",",
            "            \"chat.read\",",
            "            \"chat.write\",",
            "            \"multiplayer.connect\"",
            "        ],",
            "        iat: IssuedAt,",
            "        exp: ExpiresAt,",
            "        jti: TokenId,",
            "        nbf: IssuedAt",
            "    };",
            "",
            "    const EncodedHeader = Buffer.from(JSON.stringify(Header)).toString(\"base64url\");",
            "    const EncodedClaims = Buffer.from(JSON.stringify(Claims)).toString(\"base64url\");",
            "    const SigningInput = EncodedHeader + \".\" + EncodedClaims;",
            "    const Signature = crypto.createHmac(\"sha256\", SessionSecret).update(SigningInput).digest(\"base64url\");",
            "    return SigningInput + \".\" + Signature;",
            "}",
            "",
            "function VerifyToken(Token) {",
            "    try {",
            "        if (typeof Token !== \"string\") return null;",
            "        const Parts = Token.split(\".\");",
            "",
            "        // Preserve legacy two-part sessions until each browser makes an authenticated request.",
            "        if (Parts.length === 2 && Parts[0] && Parts[1]) {",
            "            const [LegacyPayload, LegacySignature] = Parts;",
            "            const LegacyExpected = crypto.createHmac(\"sha256\", SessionSecret).update(LegacyPayload).digest(\"base64url\");",
            "            const Actual = Buffer.from(LegacySignature);",
            "            const Expected = Buffer.from(LegacyExpected);",
            "            if (Actual.length !== Expected.length || !crypto.timingSafeEqual(Actual, Expected)) return null;",
            "            const LegacyClaims = JSON.parse(Buffer.from(LegacyPayload, \"base64url\").toString(\"utf8\"));",
            "            if (!LegacyClaims.username || Number(LegacyClaims.expiresAt || 0) <= Date.now()) return null;",
            "            return NormalizeUsername(LegacyClaims.username);",
            "        }",
            "",
            "        if (Parts.length !== 3 || Parts.some(Part => !Part)) return null;",
            "        const [EncodedHeader, EncodedClaims, EncodedSignature] = Parts;",
            "        const Header = JSON.parse(Buffer.from(EncodedHeader, \"base64url\").toString(\"utf8\"));",
            "        if (Header.alg !== \"HS256\" || Header.typ !== \"JWT\" || Header.kid !== \"srw-session-v1\") return null;",
            "",
            "        const SigningInput = EncodedHeader + \".\" + EncodedClaims;",
            "        const ExpectedSignature = crypto.createHmac(\"sha256\", SessionSecret).update(SigningInput).digest();",
            "        const ActualSignature = Buffer.from(EncodedSignature, \"base64url\");",
            "        if (ActualSignature.length !== ExpectedSignature.length) return null;",
            "        if (!crypto.timingSafeEqual(ActualSignature, ExpectedSignature)) return null;",
            "",
            "        const Claims = JSON.parse(Buffer.from(EncodedClaims, \"base64url\").toString(\"utf8\"));",
            "        const Username = NormalizeUsername(Claims.username || Claims[\"https://storyrewritegame.com/profile\"]?.username);",
            "        const Audience = Array.isArray(Claims.aud) ? Claims.aud : [Claims.aud];",
            "        const Now = Math.floor(Date.now() / 1000);",
            "        const ExpiresAtMs = Number(Claims.expiresAt || 0);",
            "",
            "        if (!Username || !Claims.jti || !Claims.nonce || !Claims.session_id) return null;",
            "        if (Claims.iss !== \"https://storyrewritegame.com\") return null;",
            "        if (!Audience.includes(\"https://storyrewritegame.com/api\")) return null;",
            "        if (!/^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|srw_user_[a-f0-9]{24})$/i.test(String(Claims.sub || \"\"))) return null;",
            "        if (!Number.isFinite(Number(Claims.exp)) || Number(Claims.exp) <= Now) return null;",
            "        if (!Number.isFinite(ExpiresAtMs) || ExpiresAtMs <= Date.now()) return null;",
            "        if (!Number.isFinite(Number(Claims.nbf)) || Number(Claims.nbf) > Now + 10) return null;",
            "        if (!Number.isFinite(Number(Claims.iat)) || Number(Claims.iat) > Now + 60) return null;",
            "",
            "        return Username;",
            "    } catch {",
            "        return null;",
            "    }",
            "}"
        ].join("\n");

        if (Source.split(TokenFunctionsAnchor).length !== 2) {
            throw new Error("server-v24 JWT patch failed: token function anchor.");
        }
        Source = Source.replace(TokenFunctionsAnchor, TokenFunctionsReplacement);

        const SessionStoreAnchor = [
            "    const Parts = String(Token || \"\").split(\".\");",
            "    if (Parts.length !== 2) throw new Error(\"The issued session token is invalid.\");",
            "    const Claims = JSON.parse(Buffer.from(Parts[0], \"base64url\").toString(\"utf8\"));",
            "    const ExpiresAt = Number(Claims?.expiresAt || 0);"
        ].join("\n");
        const StorySlidingStoreReplacement = [
            "    const Parts = String(Token || \"\").split(\".\");",
            "    const PayloadPart = Parts.length === 2 ? Parts[0] : Parts.length === 3 ? Parts[1] : \"\";",
            "    if (!PayloadPart) throw new Error(\"The issued session token is invalid.\");",
            "    const Claims = JSON.parse(Buffer.from(PayloadPart, \"base64url\").toString(\"utf8\"));",
            "    const ExpiresAt = Number(Claims?.expiresAt || (Number(Claims?.exp || 0) * 1000));"
        ].join("\n");
        if (Source.split(SessionStoreAnchor).length !== 2) {
            throw new Error("server-v24 JWT patch failed: session-store token parser anchor.");
        }
        Source = Source.replace(SessionStoreAnchor, StorySlidingStoreReplacement);

        const CookieExpiryParserAnchor = '    try { ExpiresAt = Number(JSON.parse(Buffer.from(Parts[0] || "", "base64url").toString("utf8"))?.expiresAt || 0); } catch {}';
        const CookieExpiryParserReplacement = [
            "    const PayloadPart = Parts.length === 3 ? Parts[1] : Parts[0];",
            '    try { ExpiresAt = Number(JSON.parse(Buffer.from(PayloadPart || "", "base64url").toString("utf8"))?.expiresAt || 0); } catch {}'
        ].join("\n");
        if (Source.split(CookieExpiryParserAnchor).length !== 2) {
            throw new Error("server-v24 JWT patch failed: cookie expiry parser anchor.");
        }
        Source = Source.replace(CookieExpiryParserAnchor, CookieExpiryParserReplacement);

        const CookieMigrationAnchor = [
            '    const StoryRequestCookieToken = GetStorySessionCookieToken(Request.headers.cookie || "");',
            "    if (StoryRequestCookieToken) SetStorySessionCookie(Response, StoryRequestCookieToken);"
        ].join("\n");
        const CookieMigrationReplacement = [
            '    const StoryRequestCookieToken = GetStorySessionCookieToken(Request.headers.cookie || "");',
            "    if (StoryRequestCookieToken) {",
            "        if (StoryRequestCookieToken.split(\".\").length === 3) {",
            "            SetStorySessionCookie(Response, StoryRequestCookieToken);",
            "        } else {",
            "            const StoryMigratedToken = CreateToken(Account.username, Account.accountId);",
            "            await StoreStoryAuthSession(Account.username, StoryMigratedToken);",
            "            SetStorySessionCookie(Response, StoryMigratedToken);",
            "        }",
            "    }"
        ].join("\n");
        if (Source.split(CookieMigrationAnchor).length !== 2) {
            throw new Error("server-v24 JWT patch failed: legacy cookie migration anchor.");
        }
        Source = Source.replace(CookieMigrationAnchor, CookieMigrationReplacement);

        
        const SessionLifetimeVersionAnchor = "const BackendVersion = 67;";
        if (Source.split(SessionLifetimeVersionAnchor).length !== 2) {
            throw new Error("server-v24 session lifetime patch failed: backend version anchor.");
        }
        Source = Source.replace(SessionLifetimeVersionAnchor, [
            "const BackendVersion = 68;",
            "const StoryAuthSessionIdleDays = 30;",
            "const StoryAuthSessionAbsoluteDays = 90;",
            "const StoryAuthSessionCookieMaxAge = StoryAuthSessionAbsoluteDays * 24 * 60 * 60;"
        ].join("\n"));

        function ReplaceStorySessionFunction(SourceValue, FunctionAnchor, Replacement, Label) {
            const Start = SourceValue.indexOf(FunctionAnchor);
            if (Start < 0 || SourceValue.indexOf(FunctionAnchor, Start + FunctionAnchor.length) >= 0) {
                throw new Error("server-v24 session lifetime patch failed: " + Label + " function anchor.");
            }
            const End = SourceValue.indexOf("\n}", Start);
            if (End < 0) {
                throw new Error("server-v24 session lifetime patch failed: " + Label + " function boundary.");
            }
            return SourceValue.slice(0, Start) + Replacement + SourceValue.slice(End + 2);
        }

        const StorySlidingSchemaReplacement = [
            "async function EnsureStoryAuthSessionSchema() {",
            "    if (!Database) throw new Error(\"The account database is not configured.\");",
            "    if (!StoryAuthSessionSchemaPromise) {",
            "        StoryAuthSessionSchemaPromise = (async () => {",
            "            await Database.query(\"CREATE TABLE IF NOT EXISTS story_rewrite_sessions (username_key TEXT PRIMARY KEY, token_hash TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL, absolute_expires_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\");",
            "            await Database.query(\"ALTER TABLE story_rewrite_sessions ADD COLUMN IF NOT EXISTS absolute_expires_at TIMESTAMPTZ\");",
            "            await Database.query(\"UPDATE story_rewrite_sessions SET absolute_expires_at = created_at + INTERVAL '90 days' WHERE absolute_expires_at IS NULL\");",
            "            await Database.query(\"ALTER TABLE story_rewrite_sessions ALTER COLUMN absolute_expires_at SET NOT NULL\");",
            "            await Database.query(\"CREATE INDEX IF NOT EXISTS story_rewrite_sessions_expiry_idx ON story_rewrite_sessions (expires_at)\");",
            "            await Database.query(\"CREATE INDEX IF NOT EXISTS story_rewrite_sessions_absolute_expiry_idx ON story_rewrite_sessions (absolute_expires_at)\");",
            "            await Database.query(\"DELETE FROM story_rewrite_sessions WHERE expires_at <= NOW() OR absolute_expires_at <= NOW()\");",
            "        })().catch(Error => {",
            "            StoryAuthSessionSchemaPromise = null;",
            "            throw Error;",
            "        });",
            "    }",
            "    return StoryAuthSessionSchemaPromise;",
            "}"
        ].join("\n");
        Source = ReplaceStorySessionFunction(
            Source,
            "async function EnsureStoryAuthSessionSchema() {",
            StorySlidingSchemaReplacement,
            "session schema"
        );

        const StorySlidingStoreReplacement = [
            "async function StoreStoryAuthSession(Username, Token) {",
            "    await EnsureStoryAuthSessionSchema();",
            "",
            "    const SessionToken = typeof Token === \"string\" ? Token : \"\";",
            "    if (!SessionToken || SessionToken.length > 2048) throw new Error(\"The issued session token is invalid.\");",
            "",
            "    const UserKey = UsernameKey(Username);",
            "    const TokenHash = HashStoryAuthToken(SessionToken);",
            "    const Now = Date.now();",
            "    const IdleExpiresAt = new Date(Now + StoryAuthSessionIdleDays * 24 * 60 * 60 * 1000);",
            "    const AbsoluteExpiresAt = new Date(Now + StoryAuthSessionAbsoluteDays * 24 * 60 * 60 * 1000);",
            "",
            "    await Database.query(",
            "        \"INSERT INTO story_rewrite_sessions (username_key, token_hash, expires_at, absolute_expires_at, created_at, last_seen_at) VALUES ($1, $2, $3, $4, NOW(), NOW()) ON CONFLICT (username_key) DO UPDATE SET token_hash = EXCLUDED.token_hash, expires_at = EXCLUDED.expires_at, absolute_expires_at = EXCLUDED.absolute_expires_at, created_at = NOW(), last_seen_at = NOW()\",",
            "        [UserKey, TokenHash, IdleExpiresAt, AbsoluteExpiresAt]",
            "    );",
            "",
            "    try {",
            "        for (const ConnectedSocket of Io.sockets.sockets.values()) {",
            "            if (UsernameKey(ConnectedSocket.data?.username || \"\") !== UserKey) continue;",
            "            if (ConnectedSocket.data?.sessionTokenHash === TokenHash) continue;",
            "            ConnectedSocket.emit(\"session:conflict\", { username: String(Username || \"\") });",
            "            ConnectedSocket.disconnect(true);",
            "        }",
            "    } catch {}",
            "}"
        ].join("\n");
        Source = ReplaceStorySessionFunction(
            Source,
            "async function StoreStoryAuthSession(Username, Token) {",
            StorySlidingStoreReplacement,
            "session store"
        );

        const StorySlidingLookupReplacement = [
            "async function GetAccountByToken(Token) {",
            "    const SessionToken = typeof Token === \"string\" ? Token : \"\";",
            "    if (!SessionToken || SessionToken.length > 2048 || !Database) return null;",
            "",
            "    await EnsureStoryAuthSessionSchema();",
            "",
            "    const Result = await Database.query(",
            "        \"WITH valid_session AS (\" +",
            "        \" UPDATE story_rewrite_sessions \" +",
            "        \" SET last_seen_at = NOW(), expires_at = LEAST(NOW() + ($2::integer * INTERVAL '1 day'), absolute_expires_at) \" +",
            "        \" WHERE token_hash = $1 AND expires_at > NOW() AND absolute_expires_at > NOW() \" +",
            "        \" RETURNING username_key\" +",
            "        \") \" +",
            "        \"SELECT Account.account_id, Account.username_key, Account.username, Account.password_hash, Account.save_data, Account.created_at \" +",
            "        \"FROM accounts AS Account \" +",
            "        \"INNER JOIN valid_session AS story_session ON story_session.username_key = Account.username_key \" +",
            "        \"WHERE Account.deleted_at IS NULL LIMIT 1\",",
            "        [HashStoryAuthToken(SessionToken), StoryAuthSessionIdleDays]",
            "    );",
            "",
            "    if (!Result.rowCount) return null;",
            "",
            "    const Row = Result.rows[0];",
            "    return {",
            "        accountId: String(Row.account_id),",
            "        usernameKey: Row.username_key,",
            "        username: Row.username,",
            "        passwordHash: Row.password_hash,",
            "        save: NormalizeSave(Row.save_data),",
            "        createdAt: Row.created_at instanceof Date ? Row.created_at.toISOString() : Row.created_at",
            "    };",
            "}"
        ].join("\n");
        Source = ReplaceStorySessionFunction(
            Source,
            "async function GetAccountByToken(Token) {",
            StorySlidingLookupReplacement,
            "database-backed session validation"
        );

        const StorySlidingCookieReplacement = [
            "function SetStorySessionCookie(Response, Token) {",
            "    const SessionToken = typeof Token === \"string\" ? Token : \"\";",
            "    if (!SessionToken) return ClearStorySessionCookie(Response);",
            "",
            "    Response.setHeader(\"Set-Cookie\", [",
            "        StorySessionCookieName + \"=\" + encodeURIComponent(SessionToken) + \"; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=\" + StoryAuthSessionCookieMaxAge,",
            "        StoryLegacySessionCookieName + \"=; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT\"",
            "    ]);",
            "}"
        ].join("\n");
        Source = ReplaceStorySessionFunction(
            Source,
            "function SetStorySessionCookie(Response, Token) {",
            StorySlidingCookieReplacement,
            "session cookie"
        );

        const StorySlidingSocketGuardQueryAnchor = [
            '                        "SELECT 1 FROM accounts AS account " +',
            '                        "INNER JOIN story_rewrite_sessions AS session ON session.username_key = account.username_key " +',
            '                        "WHERE account.username_key = $1 AND account.deleted_at IS NULL " +',
            '                        "AND session.token_hash = $2 AND session.expires_at > NOW() LIMIT 1",'
        ].join("\n");
        const StorySlidingSocketGuardQueryReplacement = [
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
            '                        ") SELECT username_key FROM valid_session LIMIT 1",'
        ].join("\n");
        if (Source.split(StorySlidingSocketGuardQueryAnchor).length !== 2) {
            throw new Error("server-v24 session lifetime patch failed: multiplayer session validation anchor.");
        }
        Source = Source.replace(StorySlidingSocketGuardQueryAnchor, StorySlidingSocketGuardQueryReplacement);


        JwtSessionPatchApplied = true;
        return OriginalCompile.call(this, Source, Filename);
    }

    return OriginalCompile.call(this, Content, Filename);
};

try {
    require("./server-v23.js");
} finally {
    Module.prototype._compile = OriginalCompile;
}

if (!JwtSessionPatchApplied) {
    throw new Error("server-v24 JWT patch did not attach to the active backend.");
}
