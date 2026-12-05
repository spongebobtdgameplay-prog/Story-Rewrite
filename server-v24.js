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
        Source = Source.replace(VersionAnchor, "const BackendVersion = 68;");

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
            "    const ExpiresAt = IssuedAt + 60 * 60 * 24 * 30;",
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
        const SessionStoreReplacement = [
            "    const Parts = String(Token || \"\").split(\".\");",
            "    const PayloadPart = Parts.length === 2 ? Parts[0] : Parts.length === 3 ? Parts[1] : \"\";",
            "    if (!PayloadPart) throw new Error(\"The issued session token is invalid.\");",
            "    const Claims = JSON.parse(Buffer.from(PayloadPart, \"base64url\").toString(\"utf8\"));",
            "    const ExpiresAt = Number(Claims?.expiresAt || (Number(Claims?.exp || 0) * 1000));"
        ].join("\n");
        if (Source.split(SessionStoreAnchor).length !== 2) {
            throw new Error("server-v24 JWT patch failed: session-store token parser anchor.");
        }
        Source = Source.replace(SessionStoreAnchor, SessionStoreReplacement);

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

        const RealtimeRouteAnchor = '    if (RequestPath === "/api/me" && Request.method === "GET") return SendJson(Response, 200, { profile: PublicProfile(Account) }, Origin);';
        const RealtimeRoute = [
            "    if (RequestPath === \"/api/realtime/session\" && Request.method === \"POST\") {",
            "        if (!String(process.env.OPENAI_API_KEY || \"\").trim()) return SendJson(Response, 503, { error: \"Voice service is not configured.\" }, Origin);",
            "        const Body = await ReadJson(Request).catch(() => ({}));",
            "        const RoomCode = String(Body.roomCode || \"\").trim().toUpperCase();",
            "        if (!/^[A-Z0-9]{6}$/.test(RoomCode)) return SendJson(Response, 400, { error: \"Join a multiplayer room before starting voice.\" }, Origin);",
            "        const Room = Rooms.get(RoomCode);",
            "        if (!Room || !Room.memberNames?.has(Account.username)) return SendJson(Response, 403, { error: \"You must be a member of that room to start StoryBot voice.\" }, Origin);",
            "        const RateLimits = globalThis.__storyRewriteRealtimeRateLimits || (globalThis.__storyRewriteRealtimeRateLimits = new Map());",
            "        const RateKey = String(Account.accountId || Account.username);",
            "        const Now = Date.now();",
            "        if (Now - Number(RateLimits.get(RateKey) || 0) < 8000) return SendJson(Response, 429, { error: \"Please wait a few seconds before reconnecting voice.\" }, Origin);",
            "        RateLimits.set(RateKey, Now);",
            "        if (RateLimits.size > 1000) for (const [Key, Time] of RateLimits) if (Now - Time > 60000) RateLimits.delete(Key);",
            "        const Stage = StagesData.stages[Room.stageId] || {};",
            "        const World = Array.isArray(StagesData.worlds) ? StagesData.worlds.find(Entry => Entry.id === Stage.worldId) : null;",
            "        const RecentChat = (Array.isArray(Room.messages) ? Room.messages : []).slice(-16).map(Entry => ({ username: String(Entry?.username || \"Player\").slice(0, 40), text: String(Entry?.text || \"\").slice(0, 280), bot: Boolean(Entry?.bot) }));",
            "        const VoteState = GetVoteState(Room);",
            "        const Context = { roomCode: Room.code, status: Room.status, gameHasStarted: Room.status !== \"lobby\", hostUsername: Room.hostUsername, playerCount: Room.players.size, players: [...Room.players.values()].map(Player => ({ username: Player.username, ready: Boolean(Player.ready) })), lives: Room.lives, maxLives: Room.maxLives, world: World?.name || \"\", stage: { name: Stage.name || \"\", objective: Stage.objective || \"\", threat: Stage.threat || \"\", survivalRule: Stage.survivalRule || \"\", hint: Stage.hint || \"\", sentences: Array.isArray(Stage.sentences) ? Stage.sentences.map((Sentence, Index) => ({ index: Index + 1, text: String(Sentence || \"\").slice(0, 220) })) : [] }, votes: VoteState.votes, voteThreshold: VoteState.threshold, lastOutcome: Room.lastOutcome, recentChat: RecentChat };",
            "        const StoryBotGuest = require(\"./storybot-gemini-guest.js\");",
            "        const Instructions = StoryBotGuest.buildPrompt({ username: Account.username, question: \"\", context: Context }) + \"\\n\\nVOICE MODE: Speak naturally and concisely, as if you are continuing the existing StoryBot conversation aloud. Let the player interrupt. Wait for the player to speak before answering; do not start with a greeting unless they greet you. Do not mention model providers or that voice mode uses a separate service.\";",
            "        const SafetyIdentifier = crypto.createHash(\"sha256\").update(String(Account.accountId || Account.username)).digest(\"hex\");",
            "        let Upstream;",
            "        let Data = {};",
            "        try {",
            "            Upstream = await fetch(\"https://api.openai.com/v1/realtime/client_secrets\", {",
            "                method: \"POST\",",
            "                headers: { Authorization: \"Bearer \" + String(process.env.OPENAI_API_KEY).trim(), \"Content-Type\": \"application/json\", \"OpenAI-Safety-Identifier\": SafetyIdentifier },",
            "                body: JSON.stringify({ expires_after: { anchor: \"created_at\", seconds: 600 }, session: { type: \"realtime\", model: \"gpt-realtime-2.1\", instructions: Instructions, audio: { input: { transcription: { model: \"gpt-4o-mini-transcribe\" }, turn_detection: { type: \"server_vad\" } }, output: { voice: \"marin\" } } } }),",
            "                signal: AbortSignal.timeout(15000)",
            "            });",
            "            Data = await Upstream.json().catch(() => ({}));",
            "        } catch (Error) {",
            "            console.error(\"Realtime client secret request failed\", String(Error?.name || \"request error\"));",
            "            return SendJson(Response, 502, { error: \"Voice service could not start. Try again.\" }, Origin);",
            "        }",
            "        if (!Upstream.ok || !Data.value) {",
            "            console.error(\"Realtime client secret request failed\", Upstream.status);",
            "            return SendJson(Response, 502, { error: \"Voice service could not start. Try again.\" }, Origin);",
            "        }",
            "        return SendJson(Response, 200, { value: Data.value, expires_at: Data.expires_at, session: Data.session }, Origin);",
            "    }",
            "",
            RealtimeRouteAnchor
        ].join("\n");
        if (Source.split(RealtimeRouteAnchor).length !== 2) {
            throw new Error("server-v24 Realtime route anchor not found exactly once.");
        }
        Source = Source.replace(RealtimeRouteAnchor, RealtimeRoute);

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
