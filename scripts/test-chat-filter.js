"use strict";

const assert = require("node:assert/strict");
const Filter = require("../chat-filter.js");

const BlockedSamples = [
    "whore",
    "&#x77;hore",
    "&#x62;itchlees",
    "&#x62;itchl",
    "bitchless",
    "bitchfoool",
    "b.i.t.c.h",
    "b i t c h",
    "b1tch",
    "%62%69%74%63%68",
    "\\u0062\\u0069\\u0074\\u0063\\u0068",
    "nіgger",
    "f.a.g.g.o.t",
    "w.h.0.r.e",
    "biiiitch"
];

for (const Sample of BlockedSamples) {
    assert.equal(Filter.isBlocked(Sample), true, "Expected blocked sample: " + Sample);
}

const AllowedSamples = [
    "classroom discussion",
    "shellfish sandwich",
    "the cocktail menu",
    "This puzzle is difficult.",
    "Please pass the book.",
    "The school building is closed.",
    "I need a bigger backpack."
];

for (const Sample of AllowedSamples) {
    assert.equal(Filter.isBlocked(Sample), false, "Unexpected false positive: " + Sample);
}

assert.equal(Filter.mask("Darius says &#x77;hore"), "Darius says *****");
assert.ok(Filter.terms.length >= 100, "Expected a broad, curated moderation lexicon.");

console.log(
    "Chat filter tests passed: " + BlockedSamples.length +
    " obfuscated examples, " + AllowedSamples.length + " safe examples, " +
    Filter.terms.length + " terms."
);
