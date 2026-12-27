"use strict";

const path = require("path");
const Module = require("module");

const OriginalCompile = Module.prototype._compile;
const TargetGeneratedServer = path.resolve(__dirname, "server-v8.js");
let RoomCreationProtectionApplied = false;

Module.prototype._compile = function(Content, Filename) {
    if (Filename && path.resolve(Filename) === TargetGeneratedServer) {
        let Source = String(Content);

        const VersionAnchor = "const BackendVersion = 77;";
        if (Source.split(VersionAnchor).length !== 2) {
            throw new Error("server-v33 room protection failed: expected backend version 77 exactly once.");
        }
        Source = Source.replace(VersionAnchor, "const BackendVersion = 78;");

        const TurnstileAnchor = "async function VerifyRegistrationTurnstileToken(Token) {";
        if (Source.split(TurnstileAnchor).length !== 2) {
            throw new Error("server-v33 room protection failed: Turnstile verifier anchor.");
        }
        const Helpers = "\nasync function VerifyStoryTurnstileAction(Token, ExpectedAction) {\n    const Secret = String(process.env.TURNSTILE_SECRET_KEY || \"\").trim();\n    const ResponseToken = String(Token || \"\").trim();\n    const Action = String(ExpectedAction || \"\").trim();\n    if (!Secret || !ResponseToken || ResponseToken.length > 2048 || !/^[a-z0-9_-]{1,32}$/.test(Action)) return false;\n\n    const Controller = new AbortController();\n    const Timeout = setTimeout(() => Controller.abort(), 5000);\n    Timeout.unref?.();\n\n    try {\n        const Form = new URLSearchParams();\n        Form.set(\"secret\", Secret);\n        Form.set(\"response\", ResponseToken);\n\n        const VerificationResponse = await fetch(\n            \"https://challenges.cloudflare.com/turnstile/v0/siteverify\",\n            {\n                method: \"POST\",\n                headers: { \"Content-Type\": \"application/x-www-form-urlencoded\" },\n                body: Form,\n                signal: Controller.signal\n            }\n        );\n        if (!VerificationResponse.ok) return false;\n\n        const Result = await VerificationResponse.json();\n        const Hostname = String(Result.hostname || \"\").toLowerCase();\n        const IsKnownHostname = [\n            \"storyrewritegame.com\",\n            \"www.storyrewritegame.com\",\n            \"story-rewrite-iota.vercel.app\",\n            \"story-rewrite-git-main-spongebobtdgameplay-prog.vercel.app\",\n            \"spongebobtdgameplay-prog.github.io\"\n        ].includes(Hostname)\n            || /^story-rewrite-[a-z0-9]+-spongebobtdgameplay-prog\\.vercel\\.app$/.test(Hostname);\n        return Result?.success === true\n            && Result.action === Action\n            && IsKnownHostname;\n    } catch (Error) {\n        console.warn(\"Turnstile action verification unavailable:\", String(Error?.message || Error).slice(0, 160));\n        return false;\n    } finally {\n        clearTimeout(Timeout);\n    }\n}\n\nlet StoryRoomProofSchemaPromise = null;\nconst StoryRoomProofDifficultyBits = 16;\nconst StoryRoomProofLifetimeSeconds = 90;\n\nfunction HashStoryRoomProofValue(Purpose, Value) {\n    return crypto.createHmac(\"sha256\", SessionSecret)\n        .update(\"story-rewrite-room-proof-v1:\")\n        .update(String(Purpose || \"\"))\n        .update(\":\")\n        .update(String(Value || \"\"))\n        .digest(\"hex\");\n}\n\nasync function EnsureStoryRoomProofSchema() {\n    if (!Database) throw new Error(\"The account database is unavailable.\");\n    if (!StoryRoomProofSchemaPromise) {\n        StoryRoomProofSchemaPromise = (async () => {\n            await Database.query(\n                \"CREATE TABLE IF NOT EXISTS story_rewrite_room_proof_challenges (\" +\n                \"challenge_hash CHAR(64) PRIMARY KEY, \" +\n                \"username_key VARCHAR(32) NOT NULL, \" +\n                \"session_hash CHAR(64) NOT NULL, \" +\n                \"expires_at TIMESTAMPTZ NOT NULL, \" +\n                \"consumed_at TIMESTAMPTZ, \" +\n                \"created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\"\n            );\n            await Database.query(\n                \"CREATE INDEX IF NOT EXISTS story_rewrite_room_proof_expiry_idx \" +\n                \"ON story_rewrite_room_proof_challenges (expires_at)\"\n            );\n        })().catch(Error => {\n            StoryRoomProofSchemaPromise = null;\n            throw Error;\n        });\n    }\n    return StoryRoomProofSchemaPromise;\n}\n\nasync function IssueStoryRoomProofChallenge(Challenge, Account, StoryAuthContext) {\n    const SessionId = String(StoryAuthContext?.sessionId || \"\").trim();\n    const Username = String(Account?.username || \"\").trim();\n    if (!SessionId || !Username) throw new Error(\"A valid signed-in session is required.\");\n\n    await EnsureStoryRoomProofSchema();\n    await Database.query(\n        \"DELETE FROM story_rewrite_room_proof_challenges \" +\n        \"WHERE expires_at <= NOW() OR consumed_at < NOW() - INTERVAL '1 day'\"\n    );\n    await Database.query(\n        \"INSERT INTO story_rewrite_room_proof_challenges \" +\n        \"(challenge_hash, username_key, session_hash, expires_at) \" +\n        \"VALUES ($1, $2, $3, NOW() + ($4::integer * INTERVAL '1 second'))\",\n        [\n            HashStoryRoomProofValue(\"challenge\", Challenge),\n            UsernameKey(Username),\n            HashStoryRoomProofValue(\"session\", SessionId),\n            StoryRoomProofLifetimeSeconds\n        ]\n    );\n}\n\nfunction IsValidStoryRoomProof(Challenge, Nonce) {\n    const SafeChallenge = String(Challenge || \"\");\n    const SafeNonce = String(Nonce ?? \"\").trim();\n    if (!/^[A-Za-z0-9_-]{40,64}$/.test(SafeChallenge) || !/^\\d{1,9}$/.test(SafeNonce)) return false;\n\n    const Digest = crypto.createHash(\"sha256\")\n        .update(SafeChallenge + \":\" + SafeNonce)\n        .digest();\n    return Digest[0] === 0 && Digest[1] === 0;\n}\n\nasync function ConsumeStoryRoomProof(Body, Account, StoryAuthContext) {\n    const Challenge = String(Body?.challenge || \"\").trim();\n    const Nonce = String(Body?.nonce ?? \"\").trim();\n    const SessionId = String(StoryAuthContext?.sessionId || \"\").trim();\n    const Username = String(Account?.username || \"\").trim();\n\n    if (!SessionId || !Username || !IsValidStoryRoomProof(Challenge, Nonce)) return false;\n\n    await EnsureStoryRoomProofSchema();\n    const Result = await Database.query(\n        \"UPDATE story_rewrite_room_proof_challenges SET consumed_at = NOW() \" +\n        \"WHERE challenge_hash = $1 AND username_key = $2 AND session_hash = $3 \" +\n        \"AND consumed_at IS NULL AND expires_at > NOW() RETURNING challenge_hash\",\n        [\n            HashStoryRoomProofValue(\"challenge\", Challenge),\n            UsernameKey(Username),\n            HashStoryRoomProofValue(\"session\", SessionId)\n        ]\n    );\n    return Number(Result.rowCount || 0) === 1;\n}\n";
        Source = Source.replace(TurnstileAnchor, Helpers + "\n" + TurnstileAnchor);

        const RoomCreateAnchor = '    if (RequestPath === "/api/room/create" && Request.method === "POST") {';
        if (Source.split(RoomCreateAnchor).length !== 2) {
            throw new Error("server-v33 room protection failed: room-create route anchor.");
        }
        const RoomChallengeRoute = "    if (RequestPath === \"/api/room/challenge\" && Request.method === \"POST\") {\n        try {\n            const Body = await ReadJson(Request).catch(() => ({}));\n            const TurnstileToken = String(Body?.turnstileToken || \"\").trim();\n            if (!await VerifyStoryTurnstileAction(TurnstileToken, \"create_room\")) {\n                return SendJson(Response, 428, {\n                    error: \"Please complete the security check before creating a room.\",\n                    challengeRequired: true\n                }, Origin);\n            }\n\n            const Challenge = crypto.randomBytes(32).toString(\"base64url\");\n            await IssueStoryRoomProofChallenge(Challenge, Account, StoryAuthContext);\n            return SendJson(Response, 200, {\n                ok: true,\n                challenge: Challenge,\n                difficultyBits: StoryRoomProofDifficultyBits,\n                expiresInSeconds: StoryRoomProofLifetimeSeconds\n            }, Origin);\n        } catch (Error) {\n            console.error(\"Room creation challenge failed:\", String(Error?.message || Error).slice(0, 160));\n            return SendJson(Response, 503, {\n                error: \"Room verification is temporarily unavailable. Please try again.\"\n            }, Origin);\n        }\n    }\n\n";
        Source = Source.replace(RoomCreateAnchor, RoomChallengeRoute + RoomCreateAnchor);

        const RoomAllocationAnchor = "            const Room = CreateRoom(Account);";
        if (Source.split(RoomAllocationAnchor).length !== 2) {
            throw new Error("server-v33 room protection failed: room allocation anchor.");
        }
        Source = Source.replace(
            RoomAllocationAnchor,
            [
                "            const Body = await ReadJson(Request).catch(() => ({}));",
                "            if (!await ConsumeStoryRoomProof(Body, Account, StoryAuthContext)) {",
                "                return SendJson(Response, 428, {",
                '                    error: "Please verify this room creation request again.",',
                "                    challengeRequired: true",
                "                }, Origin);",
                "            }",
                "",
                RoomAllocationAnchor
            ].join("\n")
        );

        RoomCreationProtectionApplied = true;
        return OriginalCompile.call(this, Source, Filename);
    }

    return OriginalCompile.call(this, Content, Filename);
};

try {
    require("./server-v32.js");
} finally {
    Module.prototype._compile = OriginalCompile;
}

if (!RoomCreationProtectionApplied) {
    throw new Error("server-v33 room creation protection did not attach to the active backend.");
}