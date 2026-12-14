"use strict";

const path = require("path");
const Module = require("module");

const OriginalCompile = Module.prototype._compile;
const TargetGeneratedServer = path.resolve(__dirname, "server-v8.js");
let SharedNetworkRegistrationLimitsRemoved = false;

Module.prototype._compile = function(Content, Filename) {
    if (Filename && path.resolve(Filename) === TargetGeneratedServer) {
        let Source = String(Content);

        const VersionAnchor = "const BackendVersion = 70;";
        if (Source.split(VersionAnchor).length !== 2) {
            throw new Error("server-v27: expected backend version 70 exactly once.");
        }
        Source = Source.replace(VersionAnchor, "const BackendVersion = 71;");

        // Registration tickets and Turnstile already protect signup. A hard IP
        // quota punishes everyone behind a school gateway or shared VPN exit.
        const RegistrationRequestLimitBlock = [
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
            "        }"
        ].join("\n");

        const RegistrationRequestLimitCount = Source.split(RegistrationRequestLimitBlock).length - 1;
        if (RegistrationRequestLimitCount !== 2) {
            throw new Error("server-v27: expected two shared-IP registration request limits.");
        }
        Source = Source.split(RegistrationRequestLimitBlock).join("");

        const RegistrationCreationLimitBlock = [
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

        if (Source.split(RegistrationCreationLimitBlock).length !== 2) {
            throw new Error("server-v27: shared-IP account creation limit anchor missing or duplicated.");
        }
        Source = Source.replace(RegistrationCreationLimitBlock, "");

        SharedNetworkRegistrationLimitsRemoved = true;
        return OriginalCompile.call(this, Source, Filename);
    }

    return OriginalCompile.call(this, Content, Filename);
};

try {
    require("./server-v26.js");
} finally {
    Module.prototype._compile = OriginalCompile;
}

if (!SharedNetworkRegistrationLimitsRemoved) {
    throw new Error("server-v27 shared-network registration fix did not attach to the active backend.");
}
