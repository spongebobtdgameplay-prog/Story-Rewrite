"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");

const Source = fs.readFileSync("global-module.js", "utf8");
const Css = fs.readFileSync("global-module.css", "utf8");
const Shell = fs.readFileSync("shell.js", "utf8");

assert.equal(
    Source.split("new MutationObserver").length - 1,
    1,
    "GlobalModule must keep one mutation observer."
);
assert.doesNotMatch(
    Source,
    /new ResizeObserver|HandleGradientViewportChange|window\.addEventListener\(["']resize["'],\s*HandleGradientViewportChange/,
    "Gradient snapshots must not trigger resize-wide repaint scans."
);
assert.doesNotMatch(
    Source,
    /pointerover|pointerout|focusin|focusout/,
    "Gradient snapshots must not be driven by pointer or focus event handlers."
);

for (const Pattern of [
    /function SerializeSurfaceLayer\(/,
    /function BuildSurfaceImage\(/,
    /function ApplyRegisteredSurface\(/,
    /function ApplySurfaceTree\(/,
    /function HandleGradientMutations\(Records\)/,
    /function RepairGradients\(\)/,
    /function TagGradientElement\(Element\)/,
    /function TagGradientTree\(Element = document\.body \|\| Root\)/,
    /function RenderGradientSnapshot\(/,
    /function ApplyGradientSnapshotTree\(/,
    /function CacheGradientPseudoTree\(/,
    /const GradientSnapshotMaxEntries = 128/,
    /data-story-gradient-cache/,

    /function GetCssGradientRootStyleSignature\(\)/,
    /data-story-gradient-before-cache/,
    /data-story-gradient-after-cache/,
    /data-story-gradient-cache/,
    /Root\.dataset\.storyGradientTagger = "4"/,
    /version: "2\.3\.0"/,
    /ObserverOptions\.attributeFilter = IsGameplayPage/,
    /GradientSnapshotExclusions/,
    /Element\.matches\("\.WorldTab, \.StageNode"\)/,
    /function CacheGradientPseudos\(/
]) {
    assert.match(Source, Pattern, `Missing gradient stability contract: ${Pattern}`);
}

assert.doesNotMatch(
    Source,
    /data-story-gradient-compositor|compositedElements|will-change:\s*opacity/,
    "The fix must not promote each gradient into an individual compositor layer."
);
assert.match(
    Source,
    /rasterizedElements: \(\) => document\.querySelectorAll\('\[data-story-gradient-cache="ready"\]'\)\.length/,
    "GlobalModule must report the real count of decoded gradient snapshots."
);
assert.match(Source, /CacheGradientPseudo\(Element, "::before"\)/);
assert.match(Source, /CacheGradientPseudo\(Element, "::after"\)/);
assert.match(Source, /if \(DetectTheme\(\) !== String\(Root\.dataset\.storyGradient \|\| ""\)\)/);
assert.match(Source, /SnapshotState\?\.applied && !CaptureGradientSnapshotInline/);
assert.match(Shell, /function ScheduleFrameGradientRepair\(Frame\)/);
assert.match(Shell, /Frame\.contentWindow\?\.GlobalModule\?\.gradients\?\.repair\?\.\(\)/);
assert.match(Shell, /ScheduleFrameGradientRepair\(Frame\);/);

const RegisteredSurfaceCount = Source.split('RegisterSurface("').length - 1;
const RegisteredThemeCount = Source.split('RegisterTheme("').length - 1;
assert.ok(RegisteredSurfaceCount >= 30, "All named surface definitions should remain registered.");
assert.equal(RegisteredThemeCount, 10, "All ten shared page themes should remain registered.");

assert.doesNotMatch(Css, /will-change:\s*opacity/);
assert.match(Css, /body > \.StoryGlobalGradientBackdrop[\s\S]*?will-change:\s*transform/);
assert.match(Css, /\[data-story-gradient-before-cache="global-module"\]::before/);
assert.match(Css, /\[data-story-gradient-after-cache="global-module"\]::after/);

for (const Page of ["main.html", "levels.html", "dialog.html", "multiplayer.html"]) {
    const Html = fs.readFileSync(Page, "utf8");
    assert.match(Html, /global-module\.js\?v=/, `${Page} must load GlobalModule.`);
    assert.match(Html, /global-module\.css\?v=/, `${Page} must load GlobalModule CSS.`);
}

console.log("Full-page gradient snapshot and gameplay pseudo-layer contract passed.");
