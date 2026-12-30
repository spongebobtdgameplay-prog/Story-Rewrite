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
assert.match(Source, /function GetCssGradientRootStyleSignature\(\)/);
assert.match(Source, /const IsGameplayPage = Boolean\(document\.body\?\.classList\.contains\("GamePage"\)\)/);
assert.match(Source, /if \(!IsGameplayPage\) \{/);
assert.match(Source, /ObserverOptions\.attributeFilter = \[/);
assert.doesNotMatch(Source, /HandleGradientViewportChange|window\.addEventListener\("resize", HandleGradientViewportChange/);
assert.match(Source, /SetGradientTag\(Element, "data-story-gradient-compositor"/);
assert.ok(Source.includes('const IsHomeHero = document.body?.dataset.storyGradientTheme === "home"'));
assert.match(Source, /!IsHomeHero/);
assert.match(Source, /compositedElements: \(\) => document\.querySelectorAll/);
assert.match(Source, /version: "2\.4.3"/);
assert.match(Source, /Root\.dataset\.storyGradientTagger = "8"/);
assert.match(Source, /TagGradientElement\(Element\);/);
assert.match(Source, /for \(const \[Element, AttributeName\] of ChangedElements\)/);
assert.doesNotMatch(Source, /SetGradientTag\(Element, "data-story-gradient",/,
    "The engine must not overwrite authored data-story-gradient surface tokens.");

assert.match(Source, /rasterizedElements: \(\) => 0/);
assert.match(Source, /ObserverOptions\.attributeFilter = \[\s*"class", "style", "data-story-gradient-theme",\s*"data-story-gradient-surface", "href", "rel"/);
assert.match(Source, /data-story-gradient-root/);

const RegisteredSurfaceCount = Source.split('RegisterSurface("').length - 1;
const RegisteredThemeCount = Source.split('RegisterTheme("').length - 1;
assert.ok(RegisteredSurfaceCount >= 30, "All named surface definitions should remain registered.");
assert.equal(RegisteredThemeCount, 10, "All ten shared page themes should remain registered.");
const LargeBackgroundSurfaces = Array.from(Source.matchAll(
    /RegisterSurface\("((?:stage-map|scene-background)-[^"]+)",\s*\{([\s\S]*?)\n    \}\);/g
));
assert.equal(LargeBackgroundSurfaces.length, 11, "All stage-map and scene background surfaces should remain registered.");
for (const [, Name, Definition] of LargeBackgroundSurfaces) {
    assert.doesNotMatch(Definition, /type:\s*"radial"/,
        Name + " must use linear-only background layers.");
}
const StageNodeSurfaceDefinitions = [
    Source.match(/RegisterSurface\("chapter-map-stage-node",\s*\{([\s\S]*?)\n    \}\);/)?.[1] || "",
    Source.match(/RegisterSurface\("chapter-map-stage-node-completed",\s*\{([\s\S]*?)\n    \}\);/)?.[1] || ""
];
assert.equal(StageNodeSurfaceDefinitions.length, 2);
for (const Definition of StageNodeSurfaceDefinitions) {
    assert.ok(Definition, "Both chapter-map stage node surfaces must stay registered.");
    assert.doesNotMatch(Definition, /type:\s*"radial"/,
        "Chapter-map stage nodes must not use radial background layers.");
}
const SceneVignette = Source.match(/RegisterSurface\("scene-vignette",\s*\{([\s\S]*?)\n    \}\);/)?.[1] || "";
assert.ok(SceneVignette, "Scene vignette surface must remain registered.");
assert.doesNotMatch(SceneVignette, /type:\s*"radial"/,
    "The full-scene vignette must not reintroduce a radial background layer.");
const SceneFailureOverlay = Source.match(/RegisterSurface\\("scene-failure-overlay",\\s*\\{([\\s\\S]*?)\\n    \\}\\);/)?.[1] || "";
assert.ok(SceneFailureOverlay, "Scene failure overlay must remain registered.");
assert.doesNotMatch(SceneFailureOverlay, /type:\\s*"radial"/,
    "The full-screen scene failure overlay must not use a radial gradient.");

const MultiplayerHtml = fs.readFileSync("multiplayer.html", "utf8");
const RoomSecurityDialogRule = MultiplayerHtml.match(/\\.RoomSecurityDialog\\s*\\{([\\s\\S]*?)\\n\\}/)?.[1] || "";
assert.ok(RoomSecurityDialogRule, "Multiplayer room security dialog styles must remain present.");
assert.doesNotMatch(RoomSecurityDialogRule, /radial-gradient/i,
    "The multiplayer room security dialog must not use a radial background.");


const Css = fs.readFileSync("global-module.css", "utf8");
assert.match(Css, /body\[data-story-gradient-theme="home"\] \[data-story-gradient-compositor="global-module"\]\s*\{\s*will-change:\s*opacity;\s*\}/);
assert.match(Css, /body > \.StoryGlobalGradientBackdrop[\s\S]*?will-change:\s*transform/);
assert.match(Css, /body\[data-story-gradient-theme="home"\] \[data-story-gradient-before="native"\]::before/);
assert.match(Css, /body\[data-story-gradient-theme="home"\] \[data-story-gradient-after="native"\]::after/);
assert.match(Css, /body:not\(\[data-story-gradient-theme="home"\]\) \[data-story-gradient-compositor="global-module"\]\s*\{\s*will-change:\s*opacity;\s*\}/);
assert.match(Css, /body:not\(\[data-story-gradient-theme="home"\]\) \[data-story-gradient-before="native"\]::before/);
assert.match(Css, /body:not\(\[data-story-gradient-theme="home"\]\) \[data-story-gradient-after="native"\]::after/);
assert.doesNotMatch(Css, /body\[data-story-gradient-theme="home"\][^{}]*\{[^}]*will-change:\s*transform/);
const ReadCssVariable = Name => {
    const Start = Css.indexOf("--" + Name + ":");
    if (Start < 0) return "";
    const End = Css.indexOf(";", Start);
    return End < 0 ? "" : Css.slice(Start, End);
};
for (const Number of ["054", "055"]) {
    assert.doesNotMatch(ReadCssVariable("story-gradient-token-" + Number), /radial-gradient/i,
        "Chapter-map stage-node fallback token " + Number + " must not be radial.");
}
for (const Name of [
    "story-theme-image-parchment", "story-theme-image-paper", "story-theme-image-social",
    "story-theme-image-account", "story-theme-image-levels", "story-theme-image-think"
]) {
    assert.doesNotMatch(ReadCssVariable(Name), /radial-gradient/i,
        Name + " must remain a linear-only iframe backdrop.");
}
assert.match(ReadCssVariable("story-theme-image-home"), /radial-gradient/i,
    "The established homepage background must remain unchanged.");
for (const Number of ["046", "047", "048", "049", "050", "051", "058", "059", "060", "061", "062", "063", "070", "072"]) {
    assert.doesNotMatch(ReadCssVariable("story-gradient-token-" + Number), /radial-gradient/i,
        "Large subpage background token " + Number + " must not contain radial gradients.");
}

const MainHtml = fs.readFileSync("main.html", "utf8");
assert.ok(MainHtml.includes("global-module.css?v=20261230-nonradial-subframes3"));
assert.ok(MainHtml.includes("global-module.js?v=20261230-nonradial-subframes3"));
const BuildScript = fs.readFileSync("build-version.js", "utf8");
const ShellUiScript = fs.readFileSync("shell-ui.js", "utf8");
const BuildVersion = BuildScript.match(/const STORY_BUILD_VERSION = "([^"]+)"/)?.[1] || "";
const ShellVersion = ShellUiScript.match(/const STORY_FRONTEND_VERSION = "([^"]+)"/)?.[1] || "";
assert.ok(BuildVersion && BuildVersion === ShellVersion, "Visible and shell fallback frontend versions must match.");
const BuildVersionDigits = BuildVersion.replace(/[^0-9]/g, "");
assert.ok(MainHtml.includes(`build-version.js?v=20261230-build-v${BuildVersionDigits}`));
assert.ok(MainHtml.includes(`shell-ui.js?v=20261230-build-v${BuildVersionDigits}`));
assert.ok(MainHtml.includes('body data-story-gradient-theme="home"'));
assert.ok(MainHtml.includes('name="story-rewrite-global-module" content="2.4.4"'));

console.log("Universal native-CSS gradient discovery and compositor contract passed.");
