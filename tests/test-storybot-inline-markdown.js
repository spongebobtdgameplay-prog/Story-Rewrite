"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const Source = fs.readFileSync(require.resolve("../ai-chat.js"), "utf8");
const Line = Source.split("\n").find(Value => Value.includes("const Pattern = /"));
assert.ok(Line, "StoryBot inline Markdown regex must be present");

const Literal = Line.slice(Line.indexOf("=") + 1).trim().replace(/;$/, "");
const Pattern = vm.runInNewContext(Literal);

test("ordinary StoryBot replies are not consumed as formatting tokens", () => {
    const Reply = "StoryBot has an answer. This sentence must remain visible.";
    assert.deepEqual([...Reply.matchAll(Pattern)].map(Match => Match[0]), []);
});

test("Markdown tokens are matched without swallowing ordinary characters", () => {
    const Tick = String.fromCharCode(96);
    const Reply = "Use **bold**, *italic*, and " + Tick + "code" + Tick + ".";
    assert.deepEqual(
        [...Reply.matchAll(Pattern)].map(Match => Match[0]),
        ["**bold**", "*italic*", Tick + "code" + Tick]
    );
});

test("the renderer source uses a literal regex rather than the over-escaped dynamic pattern", () => {
    assert.match(Line, /const Pattern = \//);
    assert.doesNotMatch(Line, /new RegExp/);
});
