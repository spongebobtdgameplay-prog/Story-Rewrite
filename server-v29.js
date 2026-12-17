"use strict";

const path = require("path");
const Module = require("module");

const OriginalCompile = Module.prototype._compile;
const TargetGeneratedServer = path.resolve(__dirname, "server-v8.js");
let RegistrationReferenceFixApplied = false;

Module.prototype._compile = function(Content, Filename) {
    if (Filename && path.resolve(Filename) === TargetGeneratedServer) {
        let Source = String(Content);

        const VersionAnchor = "const BackendVersion = 72;";
        if (Source.split(VersionAnchor).length !== 2) {
            throw new Error("server-v29 registration fix failed: expected backend version 72 exactly once.");
        }
        Source = Source.replace(VersionAnchor, "const BackendVersion = 73;");

        // v27 intentionally removed shared-IP registration quotas so players
        // behind school gateways and shared VPNs are not blocked together.
        // v22's later Turnstile patch left behind a second creation-limit check
        // that still referenced the now-removed RegistrationIpKey variable.
        // Remove only that obsolete IP-based check; keep Turnstile verification
        // and the registration-ticket validation intact.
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

        const TurnstileGuard = "if (!await VerifyRegistrationTurnstileToken(Body.turnstileToken))";
        if (Source.split(TurnstileGuard).length !== 2 || Source.includes("const RecentRegistrationCreations")) {
            throw new Error("server-v29 registration fix failed: Turnstile guard was missing or stale creation check remains.");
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
