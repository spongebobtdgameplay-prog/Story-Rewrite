"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const StoryAuthCookie = require("../server-auth-cookie.js");

const SessionToken = "srs_" + "s".repeat(64);
const BearerToken = "srb_" + "b".repeat(64);

test("reads the exact matched session and bearer pair from the HttpOnly cookie", () => {
    const Value = encodeURIComponent(SessionToken + "." + BearerToken);
    const Pair = StoryAuthCookie.read({
        headers: { cookie: "theme=dark; " + StoryAuthCookie.COOKIE_NAME + "=" + Value }
    });
    assert.deepEqual(Pair, { sessionToken: SessionToken, bearerToken: BearerToken });
});

test("rejects malformed, incomplete, and mismatched cookie values", () => {
    for (const Value of [
        "srs_" + "s".repeat(64),
        "srs_" + "s".repeat(64) + ".srb_short",
        "srs_" + "s".repeat(64) + ".srb_" + "b".repeat(64) + ".extra",
        "not-a-session.srb_" + "b".repeat(64)
    ]) {
        assert.equal(
            StoryAuthCookie.read({ headers: { cookie: StoryAuthCookie.COOKIE_NAME + "=" + encodeURIComponent(Value) } }),
            null
        );
    }
    assert.equal(StoryAuthCookie.read({ headers: { cookie: "unrelated=value" } }), null);
});

test("sets a secure HttpOnly host cookie and does not expose the raw tokens in the value", () => {
    let Written = "";
    StoryAuthCookie.set({ setHeader: (Name, Value) => {
        assert.equal(Name, "Set-Cookie");
        Written = Value;
    } }, { sessionToken: SessionToken, bearerToken: BearerToken });

    assert.match(Written, /^__Host-SRWAuthV1=/);
    assert.match(Written, /; HttpOnly/);
    assert.match(Written, /; Secure/);
    assert.match(Written, /; Path=\//);
    assert.match(Written, /; SameSite=Lax/);
    assert.match(Written, /; Max-Age=7776000/);
    assert.equal(Written.includes(SessionToken), false);
    assert.equal(Written.includes(BearerToken), false);
});

test("clears the same host cookie on logout", () => {
    let Written = "";
    StoryAuthCookie.clear({ setHeader: (Name, Value) => {
        assert.equal(Name, "Set-Cookie");
        Written = Value;
    } });
    assert.match(Written, /^__Host-SRWAuthV1=;/);
    assert.match(Written, /; Max-Age=0/);
    assert.match(Written, /; HttpOnly/);
    assert.match(Written, /; Secure/);
});
