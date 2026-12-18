"use strict";

const path = require("path");
const Module = require("module");

const OriginalCompile = Module.prototype._compile;
const TargetGeneratedServer = path.resolve(__dirname, "server-v8.js");
let RegistrationReferenceFixApplied = false;

Module.prototype._compile = function(Content, Filename) {
    if (Filename && path.resolve(Filename) === TargetGeneratedServer) {
        let Source = String(Content);

        const VersionAnchor = "const BackendVersion = 73;";
        if (Source.split(VersionAnchor).length !== 2) {
            throw new Error("server-v29 authorization patch failed: expected backend version 73 exactly once.");
        }
        Source = Source.replace(VersionAnchor, "const BackendVersion = 74;");

        // Registration is protected by Turnstile and a one-time ticket.
        // A hard IP quota punishes unrelated players behind school gateways,
        // libraries, households, and shared VPN exits.
        // Remove the stale v22 creation check left behind after v27 removed
        // the shared-IP request and creation quotas.
        const StaleRegistrationCreationLimitBlock = [
            "            const RecentRegistrationCreations = (RegistrationCreationTimes.get(RegistrationIpKey) || [])",
            "                .filter(At => RegistrationNow - Number(At || 0) < RegistrationCreationWindowMs);",
            "            if (RecentRegistrationCreations.length >= RegistrationCreationMax) {",
            "                const RetryAfterSeconds = Math.max(",
            "                    1,",
            "                    Math.ceil((RegistrationCreationWindowMs - (RegistrationNow - RecentRegistrationCreations[0])) / 1000)",
            "                );",
            "                return SendJson(Response, 429, {",
            '                    error: "This network has reached its account creation limit. Please try again later.",',
            "                    retryAfter: RetryAfterSeconds",
            "                }, Origin);",
            "            }"
        ].join("\n");

        if (Source.split(StaleRegistrationCreationLimitBlock).length !== 2) {
            throw new Error("server-v29 registration fix failed: expected the stale IP-based creation check exactly once.");
        }
        Source = Source.replace(StaleRegistrationCreationLimitBlock, "");

        const SharedIpRegistrationQuotaMarkers = [
            "const RegistrationIpKey = GetLoginClientKey(Request);",
            "const RecentRegistrationCreations",
            'error: "Too many account creation requests from this network. Please try again later.",',
            'error: "This network has reached its account creation limit. Please try again later.",'
        ];
        if (SharedIpRegistrationQuotaMarkers.some(Marker => Source.includes(Marker))) {
            throw new Error("server-v29 registration fix failed: a shared-IP registration quota remains in the active backend.");
        }

        const AccountProfileAnchor = '    if (RequestPath === "/api/me" && Request.method === "GET") return SendJson(Response, 200, { profile: PublicProfile(Account) }, Origin);';
        if (Source.split(AccountProfileAnchor).length !== 2) {
            throw new Error("server-v29 authorization patch failed: expected one /api/me profile route.");
        }
        const AccountProfileReplacement = [
            '    if (RequestPath === "/api/me" && Request.method === "GET") {',
            '        const Profile = PublicProfile(Account);',
            '        Profile.thinkAccess = false;',
            '        try {',
            '            Profile.thinkAccess = await GetThinkRuntime().hasAccess(Account.username);',
            '        } catch (Error) {',
            '            console.error("Think access hint lookup failed", Error);',
            '        }',
            '        return SendJson(Response, 200, { profile: Profile }, Origin);',
            '    }'
        ].join("\\n");
        Source = Source.replace(AccountProfileAnchor, AccountProfileReplacement);

        const RegistrationProtectionGuards = [
            "if (!await VerifyRegistrationTurnstileToken(Body.turnstileToken))",
            "if (!await ConsumeRegistrationTicket(Body.registrationTicket, Request, Username))"
        ];
        for (const Guard of RegistrationProtectionGuards) {
            if (Source.split(Guard).length !== 2) {
                throw new Error("server-v29 registration fix failed: Turnstile or one-time registration-ticket protection is missing.");
            }
        }

        RegistrationReferenceFixApplied = true;
        return OriginalCompile.call(this, Source, Filename);
    }

    return OriginalCompile.call(this, Content, Filename);
};

try {
    require("./server-v28.js");
} finally {
    Module.prototype._compile = OriginalCompile;
}

if (!RegistrationReferenceFixApplied) {
    throw new Error("server-v29 registration reference fix did not attach to the active backend.");
}
