"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");

const Source = fs.readFileSync("global-module.js", "utf8");

assert.equal(
    Source.split("new MutationObserver").length - 1,
    1,
    "GlobalModule should have one mutation observer for theme/surface reconciliation."
);
assert.doesNotMatch(
    Source,
    /new ResizeObserver|ApplyCssGradient|RenderCssGradient|GetCssGradientImage|toDataURL|createElement\(["']canvas["']\)/,
    "The old resize/canvas/PNG renderers must not remain in the gradient engine."
);
assert.doesNotMatch(
    Source,
    /pointerover|pointerout|focusin|focusout/,
    "Gradient rendering must not be driven by hover/focus event handlers."
);
assert.match(Source, /function SerializeSurfaceLayer\(/);
assert.match(Source, /function BuildSurfaceImage\(/);
assert.match(Source, /return "linear-gradient\("/);
assert.match(Source, /return "radial-gradient\(circle farthest-corner at "/);
assert.match(Source, /function ApplyRegisteredSurface\(/);
assert.match(Source, /function ApplySurfaceTree\(/);
assert.match(Source, /function HandleGradientMutations\(Records\)/);
assert.match(Source, /function RepairGradients\(\)/);
assert.match(Source, /function TagGradientElement\(Element\)/);
assert.match(Source, /function TagGradientTree\(Element = document\.body \|\| Root\)/);
assert.match(Source, /TagGradientTree\(document\.body\);/);
assert.match(Source, /attributeFilter: \["class", "style", "data-story-gradient-theme"/);
assert.match(Source, /compositedElements: \(\) => document\.querySelectorAll/);
assert.match(Source, /version: "2\.1\.0"/);
assert.match(Source, /Root\.dataset\.storyGradientTagger = "2"/);
assert.doesNotMatch(Source, /SetGradientTag\(Element, "data-story-gradient",/,
    "The engine must not overwrite authored data-story-gradient surface tokens.");

assert.match(Source, /rasterizedElements: \(\) => 0/);
assert.match(Source, /attributeFilter: \["class", "style", "data-story-gradient-theme", "data-story-gradient-surface", "href", "rel"\]/);
assert.match(Source, /data-story-gradient-root/);

const RegisteredSurfaceCount = Source.split('RegisterSurface("').length - 1;
const RegisteredThemeCount = Source.split('RegisterTheme("').length - 1;
assert.ok(RegisteredSurfaceCount >= 30, "All named surface definitions should remain registered.");
assert.equal(RegisteredThemeCount, 10, "All ten shared page themes should remain registered.");

const Css = fs.readFileSync("global-module.css", "utf8");
assert.match(Css, /data-story-gradient-compositor="global-module"\]\)\s*\{\s*will-change:\s*opacity;/);
assert.match(Css, /data-story-gradient-before="native"\]\)::before/);
assert.match(Css, /data-story-gradient-after="native"\]\)::after/);

console.log("Universal native-CSS gradient discovery and compositor contract passed.");
