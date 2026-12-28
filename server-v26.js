"use strict";
const path = require("path");
const Module = require("module");
const OriginalCompile = Module.prototype._compile;
const TargetGeneratedServer = path.resolve(__dirname, "server-v8.js");
let LoginSecurityPatchApplied = false;

Module.prototype._compile = function(Content, Filename) {
    if (Filename && path.resolve(Filename) === TargetGeneratedServer) {
        let Source = String(Content);
        const VersionAnchor = "const BackendVersion = 69;";
        if (Source.split(VersionAnchor).length !== 2) throw new Error("server-v26: expected backend version 69 exactly once.");
        Source = Source.replace(VersionAnchor, "const BackendVersion = 70;");

        const LegacyConstants = [
            "const LoginIpWindowMs = Math.max(60000, Number(process.env.LOGIN_IP_WINDOW_MS || 10 * 60 * 1000));",
            "const LoginAccountWindowMs = Math.max(60000, Number(process.env.LOGIN_ACCOUNT_WINDOW_MS || 15 * 60 * 1000));",
            "const LoginIpMaxFailures = Math.max(3, Math.min(100, Number(process.env.LOGIN_IP_MAX_FAILURES || 10)));",
            "const LoginAccountMaxFailures = Math.max(3, Math.min(100, Number(process.env.LOGIN_ACCOUNT_MAX_FAILURES || 8)));",
            "const LoginLockoutMs = Math.max(30000, Number(process.env.LOGIN_LOCKOUT_MS || 15 * 60 * 1000));",
            "const LoginDelayBaseMs = Math.max(100, Number(process.env.LOGIN_DELAY_BASE_MS || 500));",
            "const LoginDelayMaxMs = Math.max(LoginDelayBaseMs, Number(process.env.LOGIN_DELAY_MAX_MS || 10000));",
            "const LoginRateCleanupMs = Math.max(60000, Number(process.env.LOGIN_RATE_CLEANUP_MS || 5 * 60 * 1000));",
            "const LoginGenericError = \"Wrong username or password.\";",
            "",
            "const LoginIpFailures = new Map();",
            "const LoginAccountFailures = new Map();"
        ].join("\n");
        if (Source.split(LegacyConstants).length !== 2) throw new Error("server-v26: legacy limiter constants not found exactly once.");
        Source = Source.replace(LegacyConstants, 'const LoginGenericError = "Wrong username or password.";');

        const LegacyHelpersStart = "function ReadLoginFailureState(Store, Key, WindowMs, Now) {";
        const LegacyHelpersEnd = "LoginRateCleanupTimer.unref?.();";
        const LegacyStartIndex = Source.indexOf(LegacyHelpersStart);
        const LegacyEndIndex = Source.indexOf(LegacyHelpersEnd, LegacyStartIndex);
        if (LegacyStartIndex < 0 || LegacyEndIndex < 0) throw new Error("server-v26: legacy limiter helpers not found.");
        Source = Source.slice(0, LegacyStartIndex) + Source.slice(LegacyEndIndex + LegacyHelpersEnd.length);

        const Helpers = String.raw`
const LoginSecurityWindowMs = 5 * 60 * 1000;
const LoginSecurityIpWindowMs = 10 * 60 * 1000;
const LoginSecurityAlertThreshold = 5;
const LoginSecurityAlertCooldownMs = 30 * 60 * 1000;
let LoginSecuritySchemaPromise = null;

async function PasswordMatchesAsync(Password, StoredHash) {
    try {
        const Parts = String(StoredHash || "").split("$");
        if (Parts.length !== 3 || Parts[0] !== "scrypt") return false;
        const Salt = Buffer.from(Parts[1], "hex");
        const Expected = Buffer.from(Parts[2], "hex");
        if (Salt.length < 8 || Expected.length !== 64) return false;
        const Actual = await new Promise(Resolve => {
            crypto.scrypt(String(Password || ""), Salt, Expected.length, (Error, Derived) => {
                Resolve(Error ? null : Derived);
            });
        });
        return Boolean(Actual && Actual.length === Expected.length && crypto.timingSafeEqual(Actual, Expected));
    } catch {
        return false;
    }
}

function HashLoginSecurityKey(Scope, Value) {
    return crypto.createHmac("sha256", SessionSecret)
        .update("story-rewrite-login-security-v2:")
        .update(String(Scope || "")).update(":").update(String(Value || ""))
        .digest("hex");
}

function EnsureLoginSecuritySchema() {
    if (!Database) return Promise.reject(new Error("Login security database is unavailable."));
    if (!LoginSecuritySchemaPromise) {
        LoginSecuritySchemaPromise = (async () => {
            await Database.query(
                "CREATE TABLE IF NOT EXISTS story_login_security_counters (" +
                "scope TEXT NOT NULL CHECK (scope IN ('account', 'ip'))," +
                "subject_hash CHAR(64) NOT NULL," +
                "failure_count INTEGER NOT NULL DEFAULT 0 CHECK (failure_count >= 0)," +
                "window_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW()," +
                "last_failed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()," +
                "last_alerted_at TIMESTAMPTZ," +
                "PRIMARY KEY (scope, subject_hash))"
            );
            await Database.query(
                "CREATE INDEX IF NOT EXISTS story_login_security_recent_idx " +
                "ON story_login_security_counters (last_failed_at DESC)"
            );
            await Database.query(
                "CREATE TABLE IF NOT EXISTS story_safety_notifications (" +
                "id BIGSERIAL PRIMARY KEY," +
                "recipient_username_key TEXT NOT NULL," +
                "category VARCHAR(24) NOT NULL DEFAULT 'security'," +
                "title VARCHAR(120) NOT NULL," +
                "body TEXT NOT NULL," +
                "alert_key CHAR(64) NOT NULL UNIQUE," +
                "created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()," +
                "read_at TIMESTAMPTZ)"
            );
            await Database.query(
                "CREATE INDEX IF NOT EXISTS story_safety_notifications_recipient_idx " +
                "ON story_safety_notifications (recipient_username_key, id DESC)"
            );
            await Database.query(
                "DELETE FROM story_login_security_counters WHERE last_failed_at < NOW() - INTERVAL '30 days'"
            );
        })().catch(Error => { LoginSecuritySchemaPromise = null; throw Error; });
    }
    return LoginSecuritySchemaPromise;
}

async function RecordPersistentLoginFailure(Scope, RawKey, WindowMs) {
    if (!RawKey) return 0;
    await EnsureLoginSecuritySchema();
    const SubjectHash = HashLoginSecurityKey(Scope, RawKey);
    const Result = await Database.query(
        "INSERT INTO story_login_security_counters " +
        "(scope, subject_hash, failure_count, window_started_at, last_failed_at) " +
        "VALUES ($1, $2, 1, NOW(), NOW()) " +
        "ON CONFLICT (scope, subject_hash) DO UPDATE SET " +
        "failure_count = CASE WHEN story_login_security_counters.window_started_at <= NOW() - ($3 * INTERVAL '1 millisecond') " +
        "THEN 1 ELSE story_login_security_counters.failure_count + 1 END, " +
        "window_started_at = CASE WHEN story_login_security_counters.window_started_at <= NOW() - ($3 * INTERVAL '1 millisecond') " +
        "THEN NOW() ELSE story_login_security_counters.window_started_at END, " +
        "last_failed_at = NOW() RETURNING failure_count",
        [Scope, SubjectHash, WindowMs]
    );
    return Math.max(0, Number(Result.rows?.[0]?.failure_count || 0));
}

async function ResetPersistentAccountLoginFailures(Username) {
    if (!Username) return;
    await EnsureLoginSecuritySchema();
    const SubjectHash = HashLoginSecurityKey("account", UsernameKey(Username));
    await Database.query(
        "UPDATE story_login_security_counters SET failure_count = 0, window_started_at = NOW() " +
        "WHERE scope = 'account' AND subject_hash = $1",
        [SubjectHash]
    );
}

async function MaybeCreateSafetyBotLoginNotice(Account, AccountFailureCount) {
    if (!Account || AccountFailureCount < LoginSecurityAlertThreshold) return false;
    await EnsureLoginSecuritySchema();
    const AccountKey = UsernameKey(Account.username);
    const SubjectHash = HashLoginSecurityKey("account", AccountKey);
    const AlertBucket = Math.floor(Date.now() / LoginSecurityAlertCooldownMs);
    const AlertKey = HashLoginSecurityKey("notification", SubjectHash + ":" + AlertBucket);
    const Result = await Database.query(
        "WITH alert_gate AS (" +
        " UPDATE story_login_security_counters SET last_alerted_at = NOW() " +
        " WHERE scope = 'account' AND subject_hash = $1 AND failure_count >= $2 " +
        " AND (last_alerted_at IS NULL OR last_alerted_at <= NOW() - ($3 * INTERVAL '1 millisecond')) RETURNING 1" +
        ") INSERT INTO story_safety_notifications " +
        "(recipient_username_key, category, title, body, alert_key) " +
        "SELECT $4, 'security', $5, $6, $7 FROM alert_gate " +
        "ON CONFLICT (alert_key) DO NOTHING RETURNING id",
        [
            SubjectHash,
            LoginSecurityAlertThreshold,
            LoginSecurityAlertCooldownMs,
            AccountKey,
            "Unusual sign-in activity",
            "Safety Bot noticed several unsuccessful sign-in attempts for your account. Your account is still accessible: a correct password can sign in normally. No password was changed. If you do not recognize these attempts, consider changing your password and reviewing your active sessions.",
            AlertKey
        ]
    );
    return Number(Result.rowCount || 0) > 0;
}

async function LoadStorySafetyNotifications(Username, LimitValue = 8) {
    await EnsureLoginSecuritySchema();
    const Limit = Math.max(1, Math.min(20, Number(LimitValue) || 8));
    const Result = await Database.query(
        "SELECT id, category, title, body, created_at, read_at FROM story_safety_notifications " +
        "WHERE recipient_username_key = $1 ORDER BY id DESC LIMIT $2",
        [UsernameKey(Username), Limit]
    );
    return Result.rows.map(Row => ({
        id: String(Row.id),
        category: String(Row.category || "security"),
        title: String(Row.title || "Security notice"),
        body: String(Row.body || ""),
        createdAt: Row.created_at instanceof Date ? Row.created_at.toISOString() : Row.created_at,
        readAt: Row.read_at instanceof Date ? Row.read_at.toISOString() : (Row.read_at || null)
    }));
}


async function LoadStoryInbox(Username, LimitValue = 20) {
    await EnsureStorySocialSchema();

    const CurrentKey = UsernameKey(Username);
    const Limit = Math.max(1, Math.min(50, Number(LimitValue) || 20));
    const Result = await Database.query(
        "WITH ConversationMessages AS (" +
        " SELECT " +
        " CASE WHEN sender_username_key = $1 THEN recipient_username_key ELSE sender_username_key END AS other_username_key, " +
        " id, message, created_at, (sender_username_key = $1) AS last_message_from_me " +
        " FROM story_direct_messages " +
        " WHERE sender_username_key = $1 OR recipient_username_key = $1" +
        "), LatestMessages AS (" +
        " SELECT DISTINCT ON (other_username_key) " +
        " other_username_key, id, message AS last_message, created_at AS last_message_at, last_message_from_me " +
        " FROM ConversationMessages " +
        " WHERE other_username_key <> $1 " +
        " ORDER BY other_username_key, id DESC" +
        ") " +
        "SELECT account.username_key, account.username, account.save_data, account.created_at, " +
        "account.presence_status, account.presence_until, account.last_seen_at, " +
        "LatestMessages.last_message, LatestMessages.last_message_at, LatestMessages.last_message_from_me, " +
        "LatestMessages.id AS last_message_id " +
        "FROM LatestMessages " +
        "INNER JOIN accounts AS account ON account.username_key = LatestMessages.other_username_key " +
        "AND account.deleted_at IS NULL " +
        "ORDER BY LatestMessages.id DESC LIMIT $2",
        [CurrentKey, Limit]
    );

    return Result.rows.map(Row => ({
        user: BuildStorySocialUser(Row, CurrentKey),
        lastMessage: String(Row.last_message || ""),
        lastMessageFromMe: Row.last_message_from_me === true,
        lastMessageAt: Row.last_message_at instanceof Date
            ? Row.last_message_at.toISOString()
            : (Row.last_message_at || null)
    }));
}

function GetPersistentLoginFailureDelay(AccountFailures, IpFailures) {
    const AccountDelay = AccountFailures >= 3 ? Math.min(2000, 200 * (2 ** Math.min(4, AccountFailures - 3))) : 0;
    const IpDelay = IpFailures >= 5 ? Math.min(600, 100 * (2 ** Math.min(3, IpFailures - 5))) : 0;
    return Math.min(2500, AccountDelay + IpDelay);
}
`;
        const ApiAnchor = "async function HandleApi(Request, Response, RequestPath, Origin) {";
        if (Source.split(ApiAnchor).length !== 2) throw new Error("server-v26: API handler anchor missing.");
        Source = Source.replace(ApiAnchor, Helpers + "\n\n" + ApiAnchor);

        const LoginStart = '    if (RequestPath === "/api/login" && Request.method === "POST") {';
        const LoginEnd = '    if (RequestPath === "/api/session/migrate" && Request.method === "POST") {';
        const StartIndex = Source.indexOf(LoginStart);
        const EndIndex = Source.indexOf(LoginEnd, StartIndex);
        if (StartIndex < 0 || EndIndex <= StartIndex) throw new Error("server-v26: active login route anchors missing.");

        const LoginRoute = String.raw`    if (RequestPath === "/api/login" && Request.method === "POST") {
        try {
            const Body = await ReadJson(Request);
            const RawUsername = Body && typeof Body === "object" ? String(Body.username || "").trim() : "";
            const Username = RawUsername.slice(0, 64);
            const UsernameIsValid = ValidateUsername(RawUsername);
            const IpKey = GetLoginClientKey(Request);

            const Account = await GetAccountByUsername(Username);
            const RawPassword = Body && typeof Body === "object" ? Body.password : "";
            const PasswordInput = typeof RawPassword === "string" ? RawPassword.slice(0, 128) : "";
            const PasswordIsValid = ValidatePassword(RawPassword);
            const PasswordHash = Account?.passwordHash || DummyPasswordHash;
            const PasswordMatchesResult = await PasswordMatchesAsync(PasswordInput, PasswordHash);

            if (!Account || !UsernameIsValid || !PasswordIsValid || !PasswordMatchesResult) {
                let IpFailures = 0;
                let AccountFailures = 0;
                try {
                    IpFailures = await RecordPersistentLoginFailure("ip", IpKey, LoginSecurityIpWindowMs);
                    if (Account && UsernameIsValid) {
                        AccountFailures = await RecordPersistentLoginFailure("account", Account.username, LoginSecurityWindowMs);
                        if (AccountFailures >= LoginSecurityAlertThreshold) {
                            try {
                                await MaybeCreateSafetyBotLoginNotice(Account, AccountFailures);
                            } catch (AlertError) {
                                console.error("Safety Bot sign-in notice failed:", String(AlertError?.message || AlertError).slice(0, 160));
                            }
                        }
                    }
                } catch (SecurityError) {
                    console.error("Persistent login security counter failed:", String(SecurityError?.message || SecurityError).slice(0, 160));
                }

                const DelayMs = GetPersistentLoginFailureDelay(AccountFailures, IpFailures);
                if (DelayMs > 0) await new Promise(Resolve => setTimeout(Resolve, DelayMs));
                return SendJson(Response, 401, { error: LoginGenericError }, Origin);
            }

            // Successful password checks bypass all failure delays and IP scoring.
            // Shared VPN users are never blocked by another person's failed attempts.
            try {
                await ResetPersistentAccountLoginFailures(Account.username);
            } catch (SecurityError) {
                console.error("Persistent login success reset failed:", String(SecurityError?.message || SecurityError).slice(0, 160));
            }

            if (await GetThinkRuntime().isRestricted(Account.username)) {
                return SendJson(Response, 403, { error: "Account access is temporarily restricted. Contact Story Rewrite support." }, Origin);
            }

            Account.save = NormalizeSave(Account.save);
            await SaveAccount(Account);
            const StoryIssuedToken = CreateToken(Account.username, Account.accountId);
            await StoreStoryAuthSession(Account.username, StoryIssuedToken);
            SetStorySessionCookie(Response, StoryIssuedToken);
            return SendJson(Response, 200, { profile: PublicProfile(Account), save: Account.save }, Origin);
        } catch (Error) {
            console.error("Login failed", Error);
            return SendJson(Response, 500, { error: "Could not sign in." }, Origin);
        }
    }

`;
        Source = Source.slice(0, StartIndex) + LoginRoute + Source.slice(EndIndex);

        const InboxAnchor = '    if (RequestPath === "/api/social/inbox" && Request.method === "GET") {';
        if (Source.split(InboxAnchor).length !== 2) throw new Error("server-v26: social inbox route anchor missing.");
        const ReadNoticeRoute = String.raw`    if (RequestPath === "/api/social/safety-notifications/read" && Request.method === "POST") {
        try {
            await EnsureLoginSecuritySchema();
            const Body = await ReadJson(Request).catch(() => ({}));
            const Id = String(Body?.id || "").trim();
            if (!/^\d{1,20}$/.test(Id)) return SendJson(Response, 400, { error: "Invalid safety notice." }, Origin);
            const Result = await Database.query(
                "UPDATE story_safety_notifications SET read_at = COALESCE(read_at, NOW()) " +
                "WHERE id = $1::bigint AND recipient_username_key = $2 RETURNING id",
                [Id, UsernameKey(Account.username)]
            );
            return SendJson(Response, 200, { ok: true, updated: Number(Result.rowCount || 0) > 0 }, Origin);
        } catch (Error) {
            console.error("Safety Bot notice read failed:", String(Error?.message || Error).slice(0, 160));
            return SendJson(Response, 503, { error: "Safety notices are temporarily unavailable." }, Origin);
        }
    }

`;
        Source = Source.replace(InboxAnchor, ReadNoticeRoute + InboxAnchor);

        const InboxReturnAnchor = [
            "            const Messages = await LoadStoryInbox(Account.username, Limit);",
            "            return SendJson(Response, 200, { messages: Messages }, Origin);"
        ].join("\n");
        if (Source.split(InboxReturnAnchor).length !== 2) throw new Error("server-v26: social inbox response anchor missing.");
        const InboxReturn = [
            "            const Messages = await LoadStoryInbox(Account.username, Limit);",
            "            let SafetyNotifications = [];",
            "            try { SafetyNotifications = await LoadStorySafetyNotifications(Account.username, 8); }",
            "            catch (NoticeError) { console.error('Safety Bot inbox notices unavailable:', String(NoticeError?.message || NoticeError).slice(0, 160)); }",
            "            return SendJson(Response, 200, { messages: Messages, safetyNotifications: SafetyNotifications }, Origin);"
        ].join("\n");
        Source = Source.replace(InboxReturnAnchor, InboxReturn);

        LoginSecurityPatchApplied = true;
        return OriginalCompile.call(this, Source, Filename);
    }
    return OriginalCompile.call(this, Content, Filename);
};

try {
    require("./server-v25.js");
} finally {
    Module.prototype._compile = OriginalCompile;
}

if (!LoginSecurityPatchApplied) throw new Error("server-v26 login security patch did not attach to the active backend.");
