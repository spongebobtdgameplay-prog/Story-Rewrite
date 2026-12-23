"use strict";

const path = require("path");
const Module = require("module");

const OriginalCompile = Module.prototype._compile;
const TargetGeneratedServer = path.resolve(__dirname, "server-v8.js");
let PasswordHashingPatchApplied = false;

Module.prototype._compile = function(Content, Filename) {
    if (Filename && path.resolve(Filename) === TargetGeneratedServer) {
        let Source = String(Content);

        const VersionAnchor = "const BackendVersion = 75;";
        if (Source.split(VersionAnchor).length !== 2) {
            throw new Error("server-v31 password patch failed: expected backend version 75 exactly once.");
        }

        const PasswordHelpers = String.raw`
const StoryPasswordHashing = require("./password-hashing.js");
CreatePasswordHash = StoryPasswordHashing.hashPassword;
PasswordMatchesAsync = StoryPasswordHashing.verifyPasswordHash;

let StoryDummyPasswordHashPromise = null;
async function GetStoryDummyPasswordHash() {
    if (!StoryDummyPasswordHashPromise) {
        StoryDummyPasswordHashPromise = StoryPasswordHashing.hashPassword(
            crypto.randomBytes(32).toString("base64url")
        ).catch(Error => {
            StoryDummyPasswordHashPromise = null;
            throw Error;
        });
    }
    return StoryDummyPasswordHashPromise;
}
`;

        Source = Source.replace(
            VersionAnchor,
            "const BackendVersion = 76;" + String.fromCharCode(10) + PasswordHelpers
        );

        const AccountCreationHashAnchor =
            "UsernameKey(Username), Username, CreatePasswordHash(Password), JSON.stringify(Save)";
        if (Source.split(AccountCreationHashAnchor).length !== 2) {
            throw new Error("server-v31 password patch failed: account creation hash call.");
        }
        Source = Source.replace(
            AccountCreationHashAnchor,
            "UsernameKey(Username), Username, await CreatePasswordHash(Password), JSON.stringify(Save)"
        );

        const DummyHashAnchor = "const PasswordHash = Account?.passwordHash || DummyPasswordHash;";
        if (Source.split(DummyHashAnchor).length !== 2) {
            throw new Error("server-v31 password patch failed: dummy password hash call.");
        }
        Source = Source.replace(
            DummyHashAnchor,
            "const PasswordHash = Account?.passwordHash || await GetStoryDummyPasswordHash();"
        );

        const LoginStartAnchor = '    if (RequestPath === "/api/login" && Request.method === "POST") {';
        const LoginStartIndex = Source.indexOf(LoginStartAnchor);
        const LoginSaveAnchor = "            Account.save = NormalizeSave(Account.save);";
        const LoginSaveIndex = Source.indexOf(LoginSaveAnchor, LoginStartIndex);
        if (LoginStartIndex < 0 || LoginSaveIndex <= LoginStartIndex) {
            throw new Error("server-v31 password patch failed: successful login insertion point.");
        }

        const LegacyHashUpgrade = String.raw`            if (StoryPasswordHashing.isLegacyScryptHash(Account.passwordHash)) {
                const PreviousPasswordHash = Account.passwordHash;
                const UpgradedPasswordHash = await StoryPasswordHashing.hashPassword(PasswordInput);
                const UpgradeResult = await Database.query(
                    "UPDATE accounts SET password_hash = $1, updated_at = NOW() WHERE account_id = $2 AND password_hash = $3",
                    [UpgradedPasswordHash, Account.accountId, PreviousPasswordHash]
                );

                if (Number(UpgradeResult.rowCount || 0) > 0) {
                    Account.passwordHash = UpgradedPasswordHash;
                } else {
                    const LatestAccount = await Database.query(
                        "SELECT password_hash FROM accounts WHERE account_id = $1 AND deleted_at IS NULL",
                        [Account.accountId]
                    );
                    const LatestPasswordHash = String(LatestAccount.rows?.[0]?.password_hash || "");
                    if (!await StoryPasswordHashing.verifyPasswordHash(PasswordInput, LatestPasswordHash)) {
                        return SendJson(Response, 401, { error: LoginGenericError }, Origin);
                    }
                    Account.passwordHash = LatestPasswordHash;
                }
            }

`;

        Source = Source.slice(0, LoginSaveIndex)
            + LegacyHashUpgrade
            + Source.slice(LoginSaveIndex);

        PasswordHashingPatchApplied = true;
        return OriginalCompile.call(this, Source, Filename);
    }

    return OriginalCompile.call(this, Content, Filename);
};

try {
    require("./server-v30.js");
} finally {
    Module.prototype._compile = OriginalCompile;
}

if (!PasswordHashingPatchApplied) {
    throw new Error("server-v31 password hashing patch did not attach to the active backend.");
}
