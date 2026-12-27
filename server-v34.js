"use strict";

const path = require("path");
const Module = require("module");

const OriginalCompile = Module.prototype._compile;
const TargetGeneratedServer = path.resolve(__dirname, "server-v8.js");
let PersistentTrustPassPatchApplied = false;

Module.prototype._compile = function(Content, Filename) {
    if (Filename && path.resolve(Filename) === TargetGeneratedServer) {
        let Source = String(Content);

        const VersionAnchor = "const BackendVersion = 78;";
        if (Source.split(VersionAnchor).length !== 2) {
            throw new Error("server-v34 trust-pass patch failed: expected backend version 78 exactly once.");
        }
        Source = Source.replace(VersionAnchor, "const BackendVersion = 81;");

        const HandleApiAnchor = "async function HandleApi(Request, Response, RequestPath, Origin) {";
        if (Source.split(HandleApiAnchor).length !== 2) {
            throw new Error("server-v34 trust-pass patch failed: API handler anchor.");
        }
        const TrustPassHelpers = "\nconst StoryTrustPassLifetimeDays = 30;\nlet StoryTrustPassSchemaPromise = null;\n\nfunction HashStoryTrustPass(Token) {\n    return crypto.createHmac(\"sha256\", SessionSecret)\n        .update(\"story-rewrite-trust-pass-v1:\")\n        .update(String(Token || \"\"))\n        .digest(\"hex\");\n}\n\nfunction HashStoryTrustSession(SessionId) {\n    return crypto.createHmac(\"sha256\", SessionSecret)\n        .update(\"story-rewrite-trust-session-v1:\")\n        .update(String(SessionId || \"\"))\n        .digest(\"hex\");\n}\n\nasync function EnsureStoryTrustPassSchema() {\n    if (!Database) throw new Error(\"The account database is unavailable.\");\n    if (!StoryTrustPassSchemaPromise) {\n        StoryTrustPassSchemaPromise = (async () => {\n            await Database.query(\n                \"CREATE TABLE IF NOT EXISTS story_rewrite_trust_passes (\" +\n                \"token_hash CHAR(64) PRIMARY KEY, \" +\n                \"username_key VARCHAR(32) NOT NULL, \" +\n                \"session_hash CHAR(64) NOT NULL, \" +\n                \"created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), \" +\n                \"expires_at TIMESTAMPTZ NOT NULL, \" +\n                \"revoked_at TIMESTAMPTZ)\"\n            );\n            await Database.query(\n                \"CREATE INDEX IF NOT EXISTS story_rewrite_trust_passes_owner_idx \" +\n                \"ON story_rewrite_trust_passes (username_key, session_hash, expires_at)\"\n            );\n        })().catch(Error => {\n            StoryTrustPassSchemaPromise = null;\n            throw Error;\n        });\n    }\n    return StoryTrustPassSchemaPromise;\n}\n\nasync function ValidateStoryTrustPass(Token, Account, StoryAuthContext) {\n    const SafeToken = String(Token || \"\").trim();\n    const Username = String(Account?.username || \"\").trim();\n    const SessionId = String(StoryAuthContext?.sessionId || \"\").trim();\n    if (!Username || !SessionId) return null;\n\n    await EnsureStoryTrustPassSchema();\n    const UsernameValue = UsernameKey(Username);\n    const SessionHash = HashStoryTrustSession(SessionId);\n    const TokenHash = /^srt_[A-Za-z0-9_-]{40,64}$/.test(SafeToken)\n        ? HashStoryTrustPass(SafeToken)\n        : \"\";\n\n    if (TokenHash) {\n        const ExactResult = await Database.query(\n            \"SELECT expires_at FROM story_rewrite_trust_passes \" +\n            \"WHERE token_hash = $1 AND username_key = $2 AND session_hash = $3 \" +\n            \"AND revoked_at IS NULL AND expires_at > NOW() LIMIT 1\",\n            [TokenHash, UsernameValue, SessionHash]\n        );\n        if (ExactResult.rowCount) {\n            const ExactExpiry = new Date(ExactResult.rows[0].expires_at);\n            return Number.isNaN(ExactExpiry.getTime()) ? null : ExactExpiry.toISOString();\n        }\n    }\n\n    // Recover from a missing or stale browser-cached token using the server-side\n    // verification record already issued to this exact authenticated session.\n    const SessionResult = await Database.query(\n        \"SELECT expires_at FROM story_rewrite_trust_passes \" +\n        \"WHERE username_key = $1 AND session_hash = $2 \" +\n        \"AND revoked_at IS NULL AND expires_at > NOW() \" +\n        \"ORDER BY expires_at DESC LIMIT 1\",\n        [UsernameValue, SessionHash]\n    );\n    if (!SessionResult.rowCount) return null;\n    const Expiry = new Date(SessionResult.rows[0].expires_at);\n    return Number.isNaN(Expiry.getTime()) ? null : Expiry.toISOString();\n}\n\nasync function IssueStoryTrustPass(Account, StoryAuthContext) {\n    const Username = String(Account?.username || \"\").trim();\n    const SessionId = String(StoryAuthContext?.sessionId || \"\").trim();\n    if (!Username || !SessionId) throw new Error(\"A valid signed-in session is required.\");\n\n    await EnsureStoryTrustPassSchema();\n    const UsernameValue = UsernameKey(Username);\n    const SessionHash = HashStoryTrustSession(SessionId);\n    await Database.query(\n        \"DELETE FROM story_rewrite_trust_passes WHERE expires_at <= NOW() OR revoked_at < NOW() - INTERVAL '1 day'\"\n    );\n    const Token = \"srt_\" + crypto.randomBytes(32).toString(\"base64url\");\n    const ExpiresAt = new Date(Date.now() + StoryTrustPassLifetimeDays * 24 * 60 * 60 * 1000);\n    await Database.query(\n        \"INSERT INTO story_rewrite_trust_passes \" +\n        \"(token_hash, username_key, session_hash, expires_at) VALUES ($1, $2, $3, $4)\",\n        [HashStoryTrustPass(Token), UsernameValue, SessionHash, ExpiresAt]\n    );\n    return { token: Token, expiresAt: ExpiresAt.toISOString() };\n}\n\n";
        Source = Source.replace(HandleApiAnchor, TrustPassHelpers + "\n" + HandleApiAnchor);

        const ChallengeStart = '    if (RequestPath === "/api/room/challenge" && Request.method === "POST") {';
        const CreateStart = '    if (RequestPath === "/api/room/create" && Request.method === "POST") {';
        const ChallengeIndex = Source.indexOf(ChallengeStart);
        const CreateIndex = Source.indexOf(CreateStart, ChallengeIndex + ChallengeStart.length);
        if (ChallengeIndex < 0 || CreateIndex <= ChallengeIndex) {
            throw new Error("server-v34 trust-pass patch failed: room challenge route boundaries.");
        }
        const ProtectedRoutes = "    if (RequestPath === \"/api/room/challenge\" && Request.method === \"POST\") {\n        try {\n            const Body = await ReadJson(Request).catch(() => ({}));\n            const ExistingPassExpiry = await ValidateStoryTrustPass(Body?.trustPass, Account, StoryAuthContext);\n            if (ExistingPassExpiry) {\n                return SendJson(Response, 200, { ok: true, trusted: true, expiresAt: ExistingPassExpiry }, Origin);\n            }\n\n            const TurnstileToken = String(Body?.turnstileToken || \"\").trim();\n            if (!await VerifyStoryTurnstileAction(TurnstileToken, \"multiplayer\")) {\n                return SendJson(Response, 428, {\n                    error: \"Please complete the one-time multiplayer check.\",\n                    challengeRequired: true\n                }, Origin);\n            }\n\n            const Challenge = crypto.randomBytes(32).toString(\"base64url\");\n            await IssueStoryRoomProofChallenge(Challenge, Account, StoryAuthContext);\n            return SendJson(Response, 200, {\n                ok: true,\n                challenge: Challenge,\n                difficultyBits: StoryRoomProofDifficultyBits,\n                expiresInSeconds: StoryRoomProofLifetimeSeconds\n            }, Origin);\n        } catch (Error) {\n            console.error(\"Multiplayer security challenge failed:\", String(Error?.message || Error).slice(0, 160));\n            return SendJson(Response, 503, {\n                error: \"Multiplayer verification is temporarily unavailable. Please try again.\"\n            }, Origin);\n        }\n    }\n\n    if (RequestPath === \"/api/room/verify\" && Request.method === \"POST\") {\n        try {\n            const Body = await ReadJson(Request).catch(() => ({}));\n            if (!await ConsumeStoryRoomProof(Body, Account, StoryAuthContext)) {\n                return SendJson(Response, 428, {\n                    error: \"The one-time check expired. Please verify again.\",\n                    challengeRequired: true\n                }, Origin);\n            }\n\n            const IssuedPass = await IssueStoryTrustPass(Account, StoryAuthContext);\n            return SendJson(Response, 200, {\n                ok: true,\n                trustPass: IssuedPass.token,\n                expiresAt: IssuedPass.expiresAt,\n                rememberDays: StoryTrustPassLifetimeDays\n            }, Origin);\n        } catch (Error) {\n            console.error(\"Multiplayer trust pass issue failed:\", String(Error?.message || Error).slice(0, 160));\n            return SendJson(Response, 503, {\n                error: \"Could not remember this browser. Please try again.\"\n            }, Origin);\n        }\n    }\n\n";
        Source = Source.slice(0, ChallengeIndex) + ProtectedRoutes + Source.slice(CreateIndex);

        const RoomCreateBodyAnchor = "            const Body = await ReadJson(Request).catch(() => ({}));\n            if (!await ConsumeStoryRoomProof(Body, Account, StoryAuthContext)) {";
        const RoomCreateBodyIndex = Source.indexOf(RoomCreateBodyAnchor);
        const RoomCreateCallIndex = Source.indexOf("            const Room = CreateRoom(Account);", RoomCreateBodyIndex);
        if (RoomCreateBodyIndex < 0 || RoomCreateCallIndex <= RoomCreateBodyIndex) {
            throw new Error("server-v34 trust-pass patch failed: room-create proof block.");
        }
        const RoomCreateGuard = "            const Body = await ReadJson(Request).catch(() => ({}));\n            if (!await ValidateStoryTrustPass(Body?.trustPass, Account, StoryAuthContext)) {\n                return SendJson(Response, 428, {\n                    error: \"This browser needs the one-time multiplayer check.\",\n                    code: \"SECURITY_CHECK_REQUIRED\",\n                    challengeRequired: true\n                }, Origin);\n            }\n\n";
        Source = Source.slice(0, RoomCreateBodyIndex) + RoomCreateGuard + Source.slice(RoomCreateCallIndex);

        const JoinHandlerAnchor = '    Socket.on("room:join", (Payload, Reply = () => {}) => {';
        const AsyncJoinHandler = '    Socket.on("room:join", async (Payload, Reply = () => {}) => {';
        if (Source.split(JoinHandlerAnchor).length !== 2) {
            throw new Error("server-v34 trust-pass patch failed: room-join handler anchor.");
        }
        Source = Source.replace(JoinHandlerAnchor, AsyncJoinHandler);

        const ReturningMemberAnchor = "            const ReturningMember = Room.memberNames.has(Username);";
        if (Source.split(ReturningMemberAnchor).length !== 2) {
            throw new Error("server-v34 trust-pass patch failed: returning-member anchor.");
        }
        const ReturningMemberGuard = "            const ReturningMember = Room.memberNames.has(Username);\n            if (!ReturningMember && !await ValidateStoryTrustPass(\n                Payload?.trustPass,\n                { username: Username },\n                { sessionId: Socket.data?.sessionId }\n            )) {\n                return Reply({\n                    ok: false,\n                    error: \"Verify this browser once before joining multiplayer.\",\n                    code: \"SECURITY_CHECK_REQUIRED\"\n                });\n            }";
        Source = Source.replace(ReturningMemberAnchor, ReturningMemberGuard);

        PersistentTrustPassPatchApplied = true;
        return OriginalCompile.call(this, Source, Filename);
    }

    return OriginalCompile.call(this, Content, Filename);
};

try {
    require("./server-v33.js");
} finally {
    Module.prototype._compile = OriginalCompile;
}

if (!PersistentTrustPassPatchApplied) {
    throw new Error("server-v34 persistent multiplayer trust-pass patch did not attach.");
}
