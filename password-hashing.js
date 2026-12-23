"use strict";

const crypto = require("node:crypto");
const { hash, verify } = require("@node-rs/argon2");

const ARGON2ID_OPTIONS = Object.freeze({
    algorithm: 2,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
    outputLen: 32
});

function isLegacyScryptHash(StoredHash) {
    if (typeof StoredHash !== "string") return false;
    const Parts = StoredHash.split("$");
    return Parts.length === 3
        && Parts[0] === "scrypt"
        && /^[0-9a-f]{32}$/i.test(Parts[1])
        && /^[0-9a-f]{128}$/i.test(Parts[2]);
}

async function hashPassword(Password) {
    if (typeof Password !== "string" || Password.length < 8 || Password.length > 128) {
        throw new TypeError("Password must be 8 to 128 characters.");
    }

    const Hashed = await hash(Password, ARGON2ID_OPTIONS);
    if (!Hashed.startsWith("$argon2id$")) {
        throw new Error("The password hasher did not return an Argon2id hash.");
    }
    return Hashed;
}

async function verifyPasswordHash(Password, StoredHash) {
    if (typeof Password !== "string" || Password.length > 128 || typeof StoredHash !== "string") {
        return false;
    }

    if (StoredHash.startsWith("$argon2id$")) {
        try {
            return await verify(StoredHash, Password);
        } catch {
            return false;
        }
    }

    if (!isLegacyScryptHash(StoredHash)) return false;

    const Parts = StoredHash.split("$");
    const Salt = Buffer.from(Parts[1], "hex");
    const Expected = Buffer.from(Parts[2], "hex");

    try {
        const Actual = await new Promise((Resolve, Reject) => {
            crypto.scrypt(Password, Salt, Expected.length, (Error, Derived) => {
                if (Error) Reject(Error);
                else Resolve(Derived);
            });
        });
        return Actual.length === Expected.length && crypto.timingSafeEqual(Actual, Expected);
    } catch {
        return false;
    }
}

module.exports = Object.freeze({
    ARGON2ID_OPTIONS,
    hashPassword,
    verifyPasswordHash,
    isLegacyScryptHash
});
