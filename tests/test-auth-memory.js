"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const SessionToken = "srs_" + "s".repeat(64);
const BearerToken = "srb_" + "b".repeat(64);

function loadAuthMemory(fetchImpl) {
    const window = {
        Headers,
        AbortController,
        fetch: fetchImpl,
        setTimeout,
        clearTimeout,
        location: { origin: "https://storyrewritegame.com" },
        STORY_REWRITE_SAME_ORIGIN_API: true,
        localStorage: { removeItem() {} },
        sessionStorage: { removeItem() {} }
    };
    const Source = fs.readFileSync(require.resolve("../auth-memory.js"), "utf8");
    vm.runInNewContext(Source, { window, Headers, AbortController, Promise, String, Boolean, Number, Object, Date, Math, RegExp });
    return window.StoryAuthMemory;
}

test("restores the server-issued matching pair from the first-party cookie", async () => {
    const Calls = [];
    const auth = loadAuthMemory(async (Url, Options) => {
        Calls.push({ Url, Options });
        return new Response(JSON.stringify({
            sessionToken: SessionToken,
            bearerToken: BearerToken,
            profile: { username: "TestPlayer" }
        }), { status: 200, headers: { "Content-Type": "application/json" } });
    });

    const Ready = await auth.ready;
    assert.equal(Ready.authenticated, true);
    assert.equal(auth.socketAuth().sessionToken, SessionToken);
    assert.equal(auth.socketAuth().bearerToken, BearerToken);
    assert.equal(Calls.length, 1);
    assert.equal(Calls[0].Url, "https://storyrewritegame.com/api/session/restore");
    assert.equal(Calls[0].Options.credentials, "include");
    assert.equal(Calls[0].Options.method, "POST");
});

test("authorized API requests use the same bearer/session pair and include the cookie", async () => {
    let Captured = null;
    const auth = loadAuthMemory(async (Url, Options) => {
        if (String(Url).endsWith("/api/session/restore")) {
            return new Response(JSON.stringify({ sessionToken: SessionToken, bearerToken: BearerToken }), { status: 200 });
        }
        Captured = { Url, Options };
        return new Response("{}", { status: 200 });
    });

    await auth.ready;
    await auth.fetch("https://storyrewritegame.com/api/me", { method: "GET" });
    assert.equal(Captured.Options.credentials, "include");
    const HeadersValue = new Headers(Captured.Options.headers);
    assert.equal(HeadersValue.get("Authorization"), "Bearer " + BearerToken);
    assert.equal(HeadersValue.get("X-Story-Session"), SessionToken);
});

test("an unavailable server leaves authentication false without rejecting shell startup", async () => {
    const auth = loadAuthMemory(async () => { throw new Error("network unavailable"); });
    const Ready = await auth.ready;
    assert.equal(Ready.authenticated, false);
    assert.equal(Ready.unavailable, true);
});
