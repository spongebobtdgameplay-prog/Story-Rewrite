"use strict";

const path = require("path");
const Module = require("module");

const OriginalCompile = Module.prototype._compile;
const TargetGeneratedServer = path.resolve(__dirname, "server-v8.js");
let PatchApplied = false;

Module.prototype._compile = function(Content, Filename) {
    if (Filename && path.resolve(Filename) === TargetGeneratedServer) {
        let Source = String(Content);

        const VersionAnchor = "const BackendVersion = 68;";
        if (Source.split(VersionAnchor).length !== 2) {
            throw new Error("server-v25 staged registration patch failed: expected backend version 68 exactly once.");
        }
        Source = Source.replace(VersionAnchor, "const BackendVersion = 69;");

        const HelperAnchor = "function CleanExpiredJoinRequests(Room) {";
        if (Source.split(HelperAnchor).length !== 2) {
            throw new Error("server-v25 staged registration patch failed: helper insertion anchor.");
        }

        const Helpers = [
            "let RegistrationTicketSchemaPromise = null;",
            "",
            "function HashRegistrationTicket(Value) {",
            "    return crypto.createHmac(\"sha256\", SessionSecret)",
            "        .update(\"story-rewrite-registration-ticket-v1:\")",
            "        .update(String(Value || \"\"))",
            "        .digest(\"hex\");",
            "}",
            "",
            "function HashRegistrationClient(Request) {",
            "    const ClientKey = String(GetLoginClientKey(Request) || \"unknown\");",
            "    return crypto.createHmac(\"sha256\", SessionSecret)",
            "        .update(\"story-rewrite-registration-client-v1:\")",
            "        .update(ClientKey)",
            "        .digest(\"hex\");",
            "}",
            "",
            "async function EnsureRegistrationTicketSchema() {",
            "    if (!Database) throw new Error(\"The account database is unavailable.\");",
            "    if (!RegistrationTicketSchemaPromise) {",
            "        RegistrationTicketSchemaPromise = (async () => {",
            "            await Database.query(\"CREATE TABLE IF NOT EXISTS story_rewrite_registration_tickets (ticket_hash CHAR(64) PRIMARY KEY, client_key_hash CHAR(64) NOT NULL, username_key VARCHAR(32), expires_at TIMESTAMPTZ NOT NULL, consumed_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\");",
            "            await Database.query(\"ALTER TABLE story_rewrite_registration_tickets ADD COLUMN IF NOT EXISTS username_key VARCHAR(32)\");",
            "            await Database.query(\"CREATE INDEX IF NOT EXISTS story_rewrite_registration_tickets_expiry_idx ON story_rewrite_registration_tickets (expires_at)\");",
            "        })().catch(Error => {",
            "            RegistrationTicketSchemaPromise = null;",
            "            throw Error;",
            "        });",
            "    }",
            "    return RegistrationTicketSchemaPromise;",
            "}",
            "",
            "async function IssueRegistrationTicket(Request, Username) {",
            "    await EnsureRegistrationTicketSchema();",
            "    const Ticket = crypto.randomBytes(32).toString(\"base64url\");",
            "    const TicketHash = HashRegistrationTicket(Ticket);",
            "    const ClientHash = HashRegistrationClient(Request);",
            "    const AccountUsernameKey = UsernameKey(Username);",
            "    await Database.query(\"DELETE FROM story_rewrite_registration_tickets WHERE expires_at <= NOW() OR consumed_at < NOW() - INTERVAL '1 day'\");",
            "    await Database.query(\"INSERT INTO story_rewrite_registration_tickets (ticket_hash, client_key_hash, username_key, expires_at) VALUES ($1, $2, $3, NOW() + INTERVAL '5 minutes')\", [TicketHash, ClientHash, AccountUsernameKey]);",
            "    return Ticket;",
            "}",
            "",
            "async function ConsumeRegistrationTicket(Value, Request, Username) {",
            "    const Ticket = String(Value || \"\").trim();",
            "    if (!/^[A-Za-z0-9_-]{40,64}$/.test(Ticket)) return false;",
            "    await EnsureRegistrationTicketSchema();",
            "    const Result = await Database.query(",
            "        \"UPDATE story_rewrite_registration_tickets SET consumed_at = NOW() \" +",
            "        \"WHERE ticket_hash = $1 AND client_key_hash = $2 AND username_key = $3 \" +",
            "        \"AND consumed_at IS NULL AND expires_at > NOW() RETURNING ticket_hash\",",
            "        [HashRegistrationTicket(Ticket), HashRegistrationClient(Request), UsernameKey(Username)]",
            "    );",
            "    return Number(Result.rowCount || 0) === 1;",
            "}",
            ""
        ].join("\n");
        Source = Source.replace(HelperAnchor, Helpers + "\n" + HelperAnchor);

        const RegisterRouteAnchor = '    if (RequestPath === "/api/register" && Request.method === "POST") {';
        if (Source.split(RegisterRouteAnchor).length !== 2) {
            throw new Error("server-v25 staged registration patch failed: registration route anchor.");
        }

        const ChallengeRoute = [
            '    if (RequestPath === "/api/register/challenge" && Request.method === "POST") {',
            "        const RegistrationIpKey = GetLoginClientKey(Request);",
            "        const RegistrationNow = Date.now();",
            "        const RequestLimit = TakeRegistrationRateLimitSlot(",
            "            RegistrationRequestTimes,",
            "            RegistrationIpKey,",
            "            RegistrationRequestMax,",
            "            RegistrationRequestWindowMs,",
            "            RegistrationNow",
            "        );",
            "        if (!RequestLimit.allowed) {",
            "            return SendJson(Response, 429, {",
            '                error: "Too many account creation requests from this network. Please try again later.",',
            "                retryAfter: RequestLimit.retryAfterSeconds",
            "            }, Origin);",
            "        }",
            "",
            "        try {",
            "            const Body = await ReadJson(Request);",
            "            const Username = NormalizeUsername(Body.username);",
            "            if (!ValidateUsername(Username)) {",
            "                return SendJson(Response, 400, { error: \"Username must be 3-20 letters, numbers, or underscores.\" }, Origin);",
            "            }",
            "            if (await GetAccountByUsername(Username)) {",
            "                return SendJson(Response, 409, { error: \"That username already exists.\" }, Origin);",
            "            }",
            "            if (!await VerifyRegistrationTurnstileToken(Body.turnstileToken)) {",
            "                return SendJson(Response, 428, {",
            '                    error: "Please complete the quick verification to continue.",',
            "                    challengeRequired: true",
            "                }, Origin);",
            "            }",
            "",
            "            const RegistrationTicket = await IssueRegistrationTicket(Request, Username);",
            "            return SendJson(Response, 200, {",
            "                ok: true,",
            "                registrationTicket: RegistrationTicket,",
            "                expiresInSeconds: 300",
            "            }, Origin);",
            "        } catch (Error) {",
            '            console.error("Registration challenge failed:", String(Error?.message || Error).slice(0, 160));',
            "            return SendJson(Response, 503, {",
            '                error: "Registration verification is temporarily unavailable. Please try again."',
            "            }, Origin);",
            "        }",
            "    }",
            ""
        ].join("\n");
        Source = Source.replace(RegisterRouteAnchor, ChallengeRoute + RegisterRouteAnchor);

        const TurnstileVerificationBlock = [
            "            if (!await VerifyRegistrationTurnstileToken(Body.turnstileToken)) {",
            "                return SendJson(Response, 428, {",
            '                    error: "Please complete the quick verification to continue.",',
            "                    challengeRequired: true",
            "                }, Origin);",
            "            }"
        ].join("\n");
        const FirstTurnstileVerificationIndex = Source.indexOf(TurnstileVerificationBlock);
        const FinalTurnstileVerificationIndex = Source.lastIndexOf(TurnstileVerificationBlock);
        if (FirstTurnstileVerificationIndex < 0 || FinalTurnstileVerificationIndex <= FirstTurnstileVerificationIndex) {
            throw new Error("server-v25 staged registration patch failed: final Turnstile validation anchor.");
        }
        // Preserve the new /api/register/challenge verifier and remove only the old
        // embedded verifier from the final account-creation endpoint.
        Source = Source.slice(0, FinalTurnstileVerificationIndex)
            + Source.slice(FinalTurnstileVerificationIndex + TurnstileVerificationBlock.length);

        const CreationLimitBlock = [
            "            const CreationLimit = TakeRegistrationRateLimitSlot(",
            "                RegistrationCreationTimes,",
            "                RegistrationIpKey,",
            "                RegistrationCreationMax,",
            "                RegistrationCreationWindowMs,",
            "                RegistrationNow",
            "            );",
            "            if (!CreationLimit.allowed) {",
            "                return SendJson(Response, 429, {",
            '                    error: "This network has reached its account creation limit. Please try again later.",',
            "                    retryAfter: CreationLimit.retryAfterSeconds",
            "                }, Origin);",
            "            }"
        ].join("\n");
        if (Source.split(CreationLimitBlock).length !== 2) {
            throw new Error("server-v25 staged registration patch failed: creation rate-limit anchor.");
        }
        Source = Source.replace(CreationLimitBlock, "");

        const DuplicateUsernameLine =
            '            if (await GetAccountByUsername(Username)) return SendJson(Response, 409, { error: "That username already exists." }, Origin);';
        if (Source.split(DuplicateUsernameLine).length !== 2) {
            throw new Error("server-v25 staged registration patch failed: duplicate username anchor.");
        }
        Source = Source.replace(
            DuplicateUsernameLine,
            DuplicateUsernameLine + "\n" + [
                "            if (!await ConsumeRegistrationTicket(Body.registrationTicket, Request, Username)) {",
                "                return SendJson(Response, 428, {",
                '                    error: "Please verify again before creating your account.",',
                "                    challengeRequired: true",
                "                }, Origin);",
                "            }",
                "",
                "            const CreationLimit = TakeRegistrationRateLimitSlot(",
                "                RegistrationCreationTimes,",
                "                RegistrationIpKey,",
                "                RegistrationCreationMax,",
                "                RegistrationCreationWindowMs,",
                "                RegistrationNow",
                "            );",
                "            if (!CreationLimit.allowed) {",
                "                return SendJson(Response, 429, {",
                '                    error: "This network has reached its account creation limit. Please try again later.",',
                "                    retryAfter: CreationLimit.retryAfterSeconds",
                "                }, Origin);",
                "            }"
            ].join("\n")
        );

        PatchApplied = true;
        return OriginalCompile.call(this, Source, Filename);
    }

    return OriginalCompile.call(this, Content, Filename);
};

try {
    require("./server-v24.js");
} finally {
    Module.prototype._compile = OriginalCompile;
}

if (!PatchApplied) {
    throw new Error("server-v25 staged registration patch did not attach to the active backend.");
}
