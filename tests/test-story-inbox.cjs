"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const Source = fs.readFileSync(require.resolve("../server-v26.js"), "utf8");
const Match = Source.match(/const Helpers = String\.raw\x60([\s\S]*?)\x60;\s*const ApiAnchor/);
assert.ok(Match, "server-v26 must define its injected API helpers");

function CreateInboxContext(Rows) {
    const Calls = [];
    const Sandbox = {
        Database: {
            async query(Sql, Values) {
                Calls.push({ sql: Sql, values: Values });
                return { rows: Rows };
            }
        },
        EnsureStorySocialSchema: async () => {},
        Date,
        UsernameKey: Value => String(Value || "").trim().toLowerCase(),
        BuildStorySocialUser: (Row, ViewerKey) => ({
            username: Row.username,
            userId: Row.username_key,
            isSelf: Row.username_key === ViewerKey
        })
    };
    vm.runInNewContext(Match[1] + "\nthis.LoadStoryInbox = LoadStoryInbox;", Sandbox);
    return { LoadStoryInbox: Sandbox.LoadStoryInbox, Calls };
}

test("LoadStoryInbox returns conversation summaries in the shape used by SocialRenderInbox", async () => {
    const Timestamp = new Date("2026-12-28T05:00:00.000Z");
    const Context = CreateInboxContext([{
        username_key: "bob",
        username: "Bob",
        save_data: {},
        created_at: Timestamp,
        presence_status: "online",
        presence_until: 0,
        last_seen_at: Timestamp,
        last_message: "Hello there",
        last_message_at: Timestamp,
        last_message_from_me: false,
        last_message_id: "42"
    }]);

    const Result = await Context.LoadStoryInbox("Alice");

    assert.equal(Result.length, 1);
    assert.equal(Result[0].user.username, "Bob");
    assert.equal(Result[0].lastMessage, "Hello there");
    assert.equal(Result[0].lastMessageFromMe, false);
    assert.equal(Result[0].lastMessageAt, Timestamp.toISOString());
    assert.equal(Context.Calls.length, 1);
    assert.deepEqual(Array.from(Context.Calls[0].values), ["alice", 20]);
});

test("LoadStoryInbox bounds its limit and excludes deleted users in SQL", async () => {
    const Context = CreateInboxContext([]);
    await Context.LoadStoryInbox("Alice", 500);

    const Call = Context.Calls[0];
    assert.equal(Call.values[0], "alice");
    assert.equal(Call.values[1], 50);
    assert.match(Call.sql, /DISTINCT ON \(other_username_key\)/);
    assert.match(Call.sql, /FROM story_direct_messages/);
    assert.match(Call.sql, /account\.deleted_at IS NULL/);
    assert.match(Call.sql, /ORDER BY LatestMessages\.id DESC LIMIT \$2/);
});
