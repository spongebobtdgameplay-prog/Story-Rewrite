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
assert.match(Source, /async function AttachHostedFrame\(Frame, IsCurrent = \(\) => true\)/);
assert.match(Source, /function EnsureGradientBackdropLayers\(Backdrop\)/);
const BackdropPreparation = Source.match(
    /function EnsureGradientBackdropLayers\(Backdrop\) \{([\s\S]*?)function ActivateGradientBackdrop/
)?.[1] || "";
assert.match(BackdropPreparation, /const IsNewLayer = !Layer \|\| Layer\.parentElement !== Backdrop/);
assert.match(BackdropPreparation, /if \(IsNewLayer\) Style\.setProperty\("opacity", "0\.0001"\)/);
assert.doesNotMatch(BackdropPreparation, /\["opacity",\s*"0\.0001"\]/,
    "Preparing a destination theme must not reset opacity on the currently active layer.");
assert.match(Source, /function ActivateGradientBackdrop\(Name/);
assert.match(Source, /function CommitBackdropTheme\(Key, Options = \{\}\)/);
assert.match(Source, /data-story-gradient-backdrop-active/);
assert.match(Source, /DeferredBackdropTheme/);
assert.match(Source, /attachFrame: AttachHostedFrame/);
assert.match(Source, /ChildDocument\.documentElement\.dataset\.storyShellHosted = "1"/);
assert.match(Source, /function TagGradientElement\(Element\)/);
assert.match(Source, /const GradientInlineStyleSignatures = new WeakMap\(\)/);
assert.match(Source, /function GetGradientInlineStyleSignature\(Element\)/);
assert.match(Source, /const NextSignature = GetGradientInlineStyleSignature\(Record\.target\)/);
assert.match(Source, /if \(NextSignature !== PreviousSignature\)/);
assert.match(Source, /tagPasses: \(\) => GradientTagPasses/);
assert.match(Source, /function TagGradientTree\(Element = document\.body \|\| Root\)/);
assert.match(Source, /TagGradientTree\(document\.body\);/);
assert.match(Source, /function GetCssGradientRootStyleSignature\(\)/);
assert.match(Source, /const IsGameplayPage = Boolean\(document\.body\?\.classList\.contains\("GamePage"\)\)/);
assert.match(Source, /if \(!IsGameplayPage\) \{/);
assert.match(Source, /ObserverOptions\.attributeFilter = \[/);
assert.doesNotMatch(Source, /HandleGradientViewportChange|window\.addEventListener\("resize", HandleGradientViewportChange/);
assert.match(Source, /SetGradientTag\(Element, "data-story-gradient-compositor"/);
assert.ok(Source.includes('const HasDedicatedCompositorLayer = ["before", "after"]'));
assert.match(Source, /!HasDedicatedCompositorLayer/);
assert.doesNotMatch(Source, /Element\.classList\.contains\("HomeHero"\)/, "The shared engine must not identify one page by class name.");
assert.match(Source, /Record\.attributeName === "data-story-gradient-compositor-layer"/);
assert.match(Source, /compositedElements: \(\) => document\.querySelectorAll/);
assert.match(Source, /version: "2\.5\.0"/);
assert.match(Source, /Root\.dataset\.storyGradientTagger = "14"/);
assert.match(Source, /TagGradientElement\(Element\);/);
assert.match(Source, /for \(const \[Element, AttributeName\] of ChangedElements\)/);
assert.doesNotMatch(Source, /SetGradientTag\(Element, "data-story-gradient",/,
    "The engine must not overwrite authored data-story-gradient surface tokens.");

assert.match(Source, /rasterizedElements: \(\) => 0/);
assert.match(Source, /ObserverOptions\.attributeFilter = \[\s*"class", "style", "data-story-gradient-theme",\s*"data-story-gradient-surface", "data-story-gradient-compositor-layer", "href", "rel"/);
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
    assert.match(Definition, /type:\s*"radial"/,
        Name + " must retain their original radial lighting layers.");
}
const StageNodeSurfaceDefinitions = [
    Source.match(/RegisterSurface\("chapter-map-stage-node",\s*\{([\s\S]*?)\n    \}\);/)?.[1] || "",
    Source.match(/RegisterSurface\("chapter-map-stage-node-completed",\s*\{([\s\S]*?)\n    \}\);/)?.[1] || ""
];
assert.equal(StageNodeSurfaceDefinitions.length, 2);
for (const Definition of StageNodeSurfaceDefinitions) {
    assert.ok(Definition, "Both chapter-map stage node surfaces must stay registered.");
    assert.match(Definition, /type:\s*"radial"/,
        "Chapter-map stage nodes must retain their original radial lighting.");
}
const SceneVignette = Source.match(/RegisterSurface\("scene-vignette",\s*\{([\s\S]*?)\n    \}\);/)?.[1] || "";
assert.ok(SceneVignette, "Scene vignette surface must remain registered.");
assert.match(SceneVignette, /type:\s*"radial"/,
    "The full-scene vignette must retain its radial edge shading.");
const SceneFailureOverlay = Source.match(/RegisterSurface\("scene-failure-overlay",\s*\{([\s\S]*?)\n    \}\);/)?.[1] || "";
assert.ok(SceneFailureOverlay, "Scene failure overlay must remain registered.");
assert.match(SceneFailureOverlay, /type:\s*"radial"/,
    "The scene failure overlay must retain its radial shading.");

const MultiplayerHtml = fs.readFileSync("multiplayer.html", "utf8");
const RoomSecurityDialogRule = MultiplayerHtml.match(/\.RoomSecurityDialog\s*\{([\s\S]*?)\n\}/)?.[1] || "";
assert.ok(RoomSecurityDialogRule, "Multiplayer room security dialog styles must remain present.");
assert.match(RoomSecurityDialogRule, /radial-gradient/i,
    "The multiplayer dialog must retain its original radial highlight.");


const Css = fs.readFileSync("global-module.css", "utf8");
assert.match(Css, /body\[data-story-gradient-theme="home"\] \[data-story-gradient-compositor="global-module"\]\s*\{\s*will-change:\s*opacity;\s*\}/);
assert.match(Css, /\[data-story-gradient\^="token-"\]:not\(\[data-story-gradient-compositor-layer\]\)\s*\{\s*will-change:\s*opacity;\s*\}/);
assert.match(Css, /\[data-story-gradient-compositor-layer="after"\]::after/);
assert.match(Css, /\[data-story-gradient-surface\]\s*\{\s*will-change:\s*opacity;\s*\}/);
assert.match(Css, /body > \.StoryGlobalGradientBackdrop[\s\S]*?will-change:\s*transform/);
assert.match(Css, /body > \.StoryGlobalGradientBackdrop > \.StoryGlobalGradientLayer[\s\S]*?will-change:\s*opacity/);
assert.match(Css, /background-image:\s*none/);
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
    assert.match(ReadCssVariable("story-gradient-token-" + Number), /radial-gradient/i,
        "Chapter-map stage-node fallback token " + Number + " must retain radial shading.");
}
for (const Name of [
    "story-theme-image-parchment", "story-theme-image-paper", "story-theme-image-social",
    "story-theme-image-account", "story-theme-image-levels", "story-theme-image-think"
]) {
    assert.match(ReadCssVariable(Name), /radial-gradient/i,
        Name + " must retain its original layered gradient backdrop.");
}
for (const Number of ["046", "047", "048", "049", "050", "051", "058", "059", "060", "061", "062", "063", "070", "072"]) {
    assert.match(ReadCssVariable("story-gradient-token-" + Number), /radial-gradient/i,
        "Large background token " + Number + " must retain its radial lighting layer.");
}

const MainHtml = fs.readFileSync("main.html", "utf8");
assert.ok(MainHtml.includes("global-module.css?v=20270101-gradient-inline-style-filter1"));
assert.ok(MainHtml.includes("global-module.js?v=20270101-gradient-inline-style-filter1"));
const BuildScript = fs.readFileSync("build-version.js", "utf8");
const ShellUiScript = fs.readFileSync("shell-ui.js", "utf8");
const BuildVersion = BuildScript.match(/const STORY_BUILD_VERSION = "([^"]+)"/)?.[1] || "";
const ShellVersion = ShellUiScript.match(/const STORY_FRONTEND_VERSION = "([^"]+)"/)?.[1] || "";
assert.ok(BuildVersion && BuildVersion === ShellVersion, "Visible and shell fallback frontend versions must match.");
const BuildVersionDigits = BuildVersion.replace(/[^0-9]/g, "");
assert.ok(MainHtml.includes(`build-version.js?v=20270101-build-v${BuildVersionDigits}`));
assert.ok(MainHtml.includes(`shell-ui.js?v=20270101-build-v${BuildVersionDigits}`));
assert.ok(MainHtml.includes('body data-story-gradient-theme="home"'));
assert.ok(MainHtml.includes('data-story-gradient-compositor-layer="after"'), "The hero gradient must be isolated on its dedicated pseudo surface.");
assert.ok(MainHtml.includes('name="story-rewrite-global-module" content="2.4.9"'));


const Shell = fs.readFileSync("shell.js", "utf8");
assert.match(Shell, /await window\.GlobalModule\?\.gradients\?\.attachFrame\?\.\(Frame, IsCurrentActivation\)/,
    "The shell must hand off each active iframe to the shared GlobalModule backdrop.");
const ShellHtml = fs.readFileSync("index.html", "utf8");
const ShellFrameRule = ShellHtml.match(/(?:^|\n)\.StoryShellFrame\s*\{\s*position:\s*absolute;([^}]*)\}/)?.[1] || "";
assert.match(ShellFrameRule, /opacity:\s*0;/);
assert.match(ShellFrameRule, /will-change:\s*opacity;/);
assert.match(ShellFrameRule, /background:\s*transparent\s*!important;/,
    "The actual iframe rule must keep its canvas transparent.");
assert.match(Css, /html\[data-story-shell-hosted="1"\]\s*\{\s*background:\s*transparent\s*!important;/);
assert.match(Css, /html\[data-story-shell-hosted="1"\] body > \.StoryGlobalGradientBackdrop\s*\{\s*display:\s*none\s*!important;/);

console.log("Universal native-CSS gradient discovery and compositor contract passed.");
