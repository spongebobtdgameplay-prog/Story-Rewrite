"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { softDeleteAccount } = require("../server-account-lifecycle.js");

function makeDatabase({ deletedRows = 1, failOn = "" } = {}) {
    const calls = [];
    let released = false;
    const client = {
        async query(sql, parameters = []) {
            const normalized = String(sql).replace(/\s+/g, " ").trim();
            calls.push({ sql: normalized, parameters });
            if (failOn && normalized.includes(failOn)) throw new Error("simulated database failure");
            if (normalized.startsWith("UPDATE accounts")) {
                return {
                    rowCount: deletedRows,
                    rows: deletedRows ? [{ account_id: "account-uuid-1" }] : []
                };
            }
            return { rowCount: 1, rows: [] };
        },
        release() { released = true; }
    };
    const database = {
        async connect() { return client; },
        async query() { throw new Error("schema initialization should use the callback"); }
    };
    return { database, calls, wasReleased: () => released };
}

test("account deletion is a transactional soft delete and revokes all account credentials", async () => {
    const fake = makeDatabase();
    let ensured = false;

    const result = await softDeleteAccount(
        fake.database,
        { username: "StoryRewrite", usernameKey: "storyrewrite", accountId: "account-uuid-1" },
        async () => { ensured = true; },
        value => String(value).toLowerCase()
    );

    assert.deepEqual(result, { rowCount: 1 });
    assert.equal(ensured, true);
    assert.equal(fake.wasReleased(), true);
    assert.deepEqual(fake.calls.map(call => call.sql.split(" ")[0]), [
        "BEGIN", "UPDATE", "DELETE", "UPDATE", "UPDATE", "COMMIT"
    ]);
    assert.match(fake.calls[1].sql, /SET deleted_at = COALESCE\(deleted_at, NOW\(\)\)/);
    assert.ok(fake.calls[2].sql.includes("DELETE FROM story_rewrite_sessions WHERE username_key = $1"));
    assert.match(fake.calls[3].sql, /UPDATE story_rewrite_auth_sessions SET revoked_at/);
    assert.match(fake.calls[4].sql, /UPDATE story_rewrite_trust_passes SET revoked_at/);
    assert.ok(fake.calls.every(call => !/^DELETE FROM accounts\b/i.test(call.sql)));
});

test("already-deleted accounts do not revoke anything or report success", async () => {
    const fake = makeDatabase({ deletedRows: 0 });
    const result = await softDeleteAccount(
        fake.database,
        { username: "StoryRewrite", usernameKey: "storyrewrite", accountId: "account-uuid-1" },
        async () => {},
        value => String(value).toLowerCase()
    );

    assert.deepEqual(result, { rowCount: 0 });
    assert.deepEqual(fake.calls.map(call => call.sql.split(" ")[0]), ["BEGIN", "UPDATE", "ROLLBACK"]);
    assert.equal(fake.wasReleased(), true);
});

test("failed credential revocation rolls the soft delete back", async () => {
    const fake = makeDatabase({ failOn: "story_rewrite_auth_sessions" });
    await assert.rejects(
        softDeleteAccount(
            fake.database,
            { username: "StoryRewrite", usernameKey: "storyrewrite", accountId: "account-uuid-1" },
            async () => {},
            value => String(value).toLowerCase()
        ),
        /simulated database failure/
    );
    assert.equal(fake.calls.at(-1).sql, "ROLLBACK");
    assert.equal(fake.wasReleased(), true);
});

test("logout page uses the live auth-memory state instead of the stale restore promise", () => {
    const auth = fs.readFileSync(path.join(__dirname, "..", "auth.js"), "utf8");
    assert.match(auth, /if \(GetAuthToken\(\)\)/);
    assert.doesNotMatch(auth, /Session\?\.authenticated\s*\|\|\s*GetAuthToken\(\)/);
});

test("backend patch installs soft deletion, deleted-login rejection, and cookie clearing", () => {
    const patch = fs.readFileSync(path.join(__dirname, "..", "server-v35.js"), "utf8");
    assert.match(patch, /StoryRewriteAccountLifecycle\.softDeleteAccount/);
    assert.match(patch, /deleted_at IS NULL/);
    const cookiePatch = fs.readFileSync(path.join(__dirname, "..", "server-v32.js"), "utf8");
    assert.ok(cookiePatch.includes("ClearStoryAuthCookie(Response)"));
    assert.match(patch, /ClearStoryRewriteAuthCookies\(Response\)/);
});


test("social search exposes only an exact-match account-deleted tombstone", () => {
    const backend = fs.readFileSync(path.join(__dirname, "..", "server-v35.js"), "utf8");
    const social = fs.readFileSync(path.join(__dirname, "..", "social.js"), "utf8");
    const style = fs.readFileSync(path.join(__dirname, "..", "social.css"), "utf8");

    assert.match(backend, /SearchStorySocialUsers\(CurrentUsername, QueryValue\)/);
    assert.match(backend, /SELECT username FROM accounts WHERE username_key = \$1 AND deleted_at IS NOT NULL LIMIT 1/);
    assert.ok(backend.includes("[A-Za-z0-9_]{3,20}"));
    assert.match(backend, /username: String\(DeletedResult\.rows\[0\]\.username \|\| RawQuery\),\s+deleted: true/);
    assert.match(backend, /WHERE username_key LIKE \$1 AND deleted_at IS NULL/);
    assert.match(social, /if \(User\.deleted\)/);
    assert.match(social, /StorySocialDeletedUser/);
    assert.match(social, /Account deleted/);
    assert.match(style, /\.StorySocialDeletedUser/);
});

test("Browserbase smoke tests use the configured Chromium account without deleting it", () => {
    const browserbase = fs.readFileSync(path.join(__dirname, "..", "scripts", "browserbase-smoke-test.js"), "utf8");
    const start = browserbase.indexOf("async function RunConfiguredAccountFlow");
    const end = browserbase.indexOf("async function RunAccountFlow", start);
    assert.ok(start >= 0 && end > start, "configured Browserbase account flow must exist");
    const configuredFlow = browserbase.slice(start, end);

    assert.match(configuredFlow, /process\.env\.CHROMIUM_TEST_USERNAME/);
    assert.match(configuredFlow, /process\.env\.CHROMIUM_TEST_PASSWORD/);
    assert.match(configuredFlow, /\/api\/session/);
    assert.match(configuredFlow, /accountDeleted: false/);
    assert.doesNotMatch(configuredFlow, /\/api\/account/);
    assert.match(browserbase, /RunConfiguredAccountFlow\(Context, BaseUrl\)/);
    assert.match(browserbase, /BROWSERBASE_TEST_DISPOSABLE_ACCOUNT_FLOW/);
});
