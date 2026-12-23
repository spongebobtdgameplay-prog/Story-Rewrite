"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const {
    hashPassword,
    verifyPasswordHash,
    isLegacyScryptHash
} = require("../password-hashing.js");

async function CreateLegacyScryptHash(Password) {
    const Salt = crypto.randomBytes(16);
    const Derived = await new Promise((Resolve, Reject) => {
        crypto.scrypt(Password, Salt, 64, (Error, Result) => {
            if (Error) Reject(Error);
            else Resolve(Result);
        });
    });
    return `scrypt$${Salt.toString("hex")}$${Derived.toString("hex")}`;
}

async function Main() {
    const Password = "StoryRewrite-test-password-42!";

    const ArgonHash = await hashPassword(Password);
    assert.match(ArgonHash, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    assert.equal(await verifyPasswordHash(Password, ArgonHash), true);
    assert.equal(await verifyPasswordHash("incorrect-password", ArgonHash), false);

    const LegacyHash = await CreateLegacyScryptHash(Password);
    assert.equal(isLegacyScryptHash(LegacyHash), true);
    assert.equal(await verifyPasswordHash(Password, LegacyHash), true);
    assert.equal(await verifyPasswordHash("incorrect-password", LegacyHash), false);
    assert.equal(isLegacyScryptHash("scrypt$bad$salt"), false);
    assert.equal(await verifyPasswordHash(Password, "scrypt$bad$salt"), false);
    assert.equal(await verifyPasswordHash(Password, "$argon2id$malformed"), false);

    await assert.rejects(() => hashPassword("short"), TypeError);
    await assert.rejects(() => hashPassword("x".repeat(129)), TypeError);

    console.log("Password hashing OK: Argon2id, legacy scrypt verification, invalid hashes, and password bounds.");
}

Main().catch(Error => {
    console.error(Error);
    process.exitCode = 1;
});
