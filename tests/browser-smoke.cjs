const { chromium } = require("playwright");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");

const Root = process.cwd();
const MimeTypes = {
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2"
};

async function StartStaticPreviewServer() {
    const Server = http.createServer(async (Request, Response) => {
        try {
            const Url = new URL(Request.url || "/", "http://127.0.0.1");
            if (Url.pathname === "/__main-first-paint" || Url.pathname === "/__shell-gradient-fixture" || Url.pathname === "/__auth-gradient-fixture" || Url.pathname === "/__surface-gradient-fixture" || Url.pathname === "/__game-gradient-fixture" || Url.pathname === "/__levels-gradient-fixture") {
                const FixtureFile = ({
                    "/__shell-gradient-fixture": "index.html",
                    "/__auth-gradient-fixture": "auth.html",
                    "/__surface-gradient-fixture": "social.html",
                    "/__game-gradient-fixture": "dialog.html",
                    "/__levels-gradient-fixture": "levels.html"
                })[Url.pathname] || "main.html";
                let Html = await fs.readFile(path.join(Root, FixtureFile), "utf8");
                // Keep GlobalModule loaded so the regression test exercises
                // its real gradient renderer, but strip app/auth scripts so the
                // fixture stays deterministic and does not depend on the API.
                Html = Html.replace(/<script\b(?![^>]*\bglobal-module\.js)[^>]*>[\s\S]*?<\/script>/gi, "");
                Response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
                Response.end(Html);
                return;
            }

            const RelativePath = decodeURIComponent(Url.pathname).replace(/^\/+/, "");
            const FilePath = path.resolve(Root, RelativePath || "index.html");
            if (FilePath !== Root && !FilePath.startsWith(Root + path.sep)) {
                Response.writeHead(403);
                Response.end("Forbidden");
                return;
            }

            const Content = await fs.readFile(FilePath);
            Response.writeHead(200, {
                "content-type": MimeTypes[path.extname(FilePath).toLowerCase()] || "application/octet-stream",
                "cache-control": "no-store"
            });
            Response.end(Content);
        } catch {
            Response.writeHead(404);
            Response.end("Not found");
        }
    });

    await new Promise((Resolve, Reject) => {
        Server.once("error", Reject);
        Server.listen(0, "127.0.0.1", Resolve);
    });
    const Address = Server.address();
    return { server: Server, url: `http://127.0.0.1:${Address.port}` };
}

async function InspectMainFirstPaint(Page, BaseUrl) {
    await Page.goto(BaseUrl + "/__main-first-paint", { waitUntil: "domcontentloaded", timeout: 30000 });

    // Force the token registry to be unavailable. The page should still paint
    // its main hero, glow, buttons, and stat cards from the CSS fallback values.
    await Page.addStyleTag({
        content: `:root {
            --story-gradient-token-005: initial !important;
            --story-gradient-token-006: initial !important;
            --story-gradient-token-009: initial !important;
            --story-gradient-token-010: initial !important;
            --story-gradient-token-011: initial !important;
        }`
    });

    const Result = await Page.evaluate(() => {
        const Inspect = Selector => {
            const Element = document.querySelector(Selector);
            if (!Element) return { exists: false };
            const Style = getComputedStyle(Element);
            const AfterStyle = getComputedStyle(Element, "::after");
            const BackgroundImage = Style.backgroundImage !== "none"
                ? Style.backgroundImage
                : AfterStyle.backgroundImage;
            return {
                exists: true,
                backgroundImage: BackgroundImage,
                elementBackgroundImage: Style.backgroundImage,
                afterBackgroundImage: AfterStyle.backgroundImage,
                backgroundColor: Style.backgroundColor
            };
        };

        return {
            hero: Inspect(".HomeHero"),
            glow: Inspect(".HomeHeroGlow"),
            primaryButton: Inspect(".HomeActions .PrimaryButton"),
            statCard: Inspect(".StatCard"),
            topBar: Inspect(".TopBar"),
            brandMark: Inspect(".BrandMark"),
            rootBackground: getComputedStyle(document.documentElement).backgroundColor
        };
    });

    const CriticalSurfaces = ["hero", "glow", "primaryButton", "statCard"];
    for (const Name of CriticalSurfaces) {
        const Surface = Result[Name];
        if (!Surface?.exists) throw new Error("Main first-paint surface missing: " + Name);
        if (!Surface.backgroundImage || Surface.backgroundImage === "none") {
            throw new Error("Main first-paint gradient fallback missing: " + Name);
        }
    }
    for (const Name of ["topBar", "brandMark"]) {
        const Surface = Result[Name];
        if (!Surface?.exists || !Surface.backgroundImage || Surface.backgroundImage === "none") {
            throw new Error("Navigation first-paint gradient missing: " + Name);
        }
    }
    return Result;
}


async function InspectMainGradientStability(Page, BaseUrl) {
    await Page.setViewportSize({ width: 1768, height: 831 });
    // The Home page keeps authored CSS gradients intact while GlobalModule marks
    // each gradient background/pseudo layer for native compositor retention.
    // Check the live layer wiring through DOM changes, scrolling, and hover states.
    await Page.goto(BaseUrl + "/__main-first-paint", { waitUntil: "domcontentloaded", timeout: 30000 });
    await Page.waitForFunction(
        () => typeof window.GlobalModule?.gradients?.rasterizedElements === "function",
        null,
        { timeout: 10000 }
    );

    const Result = await Page.evaluate(async () => {
        const IsGradient = Value => /(?:linear|radial|conic)-gradient\s*\(/i.test(String(Value || ""));
        const Backdrop = document.getElementById("StoryGlobalGradientBackdrop");
        const Hero = document.querySelector(".HomeHero");
        if (!Backdrop) throw new Error("Home global gradient backdrop is missing.");
        if (!Hero) throw new Error("Home hero is missing.");

        const BackdropStyle = getComputedStyle(Backdrop);
        const GlobalCssCount = [...document.querySelectorAll('link[rel="stylesheet"]')]
            .filter(Link => /(?:^|\/)global-module\.css(?:\?|$)/.test(Link.href)).length;
        const GlobalScriptCount = [...document.querySelectorAll("script[src]")]
            .filter(Script => /(?:^|\/)global-module\.js(?:\?|$)/.test(Script.src)).length;
        const GlobalModuleRuntime = {
            version: window.GlobalModule?.version || "",
            startupMarker: document.documentElement.dataset.storyGradientTagger || "",
            cssImports: GlobalCssCount,
            scriptImports: GlobalScriptCount,
            backdropCount: document.querySelectorAll("#StoryGlobalGradientBackdrop").length,
            taggedGradientElements: window.GlobalModule?.gradients?.taggedElements?.() ?? -1,
            discoveredGradientElements: window.GlobalModule?.gradients?.discoveredElements?.() ?? -1,
            compositedGradientElements: window.GlobalModule?.gradients?.compositedElements?.() ?? -1,
            repairAvailable: typeof window.GlobalModule?.gradients?.repair === "function"
        };
        const InitialRect = Backdrop.getBoundingClientRect();
        const Root = document.documentElement;
        const Body = document.body;
        const OriginalScrollBehavior = Root.style.scrollBehavior;
        const OriginalMinHeight = Body.style.minHeight;
        let ScrollStable = false;
        let ScrollOffset = 0;

        try {
            Root.style.scrollBehavior = "auto";
            Body.style.minHeight = "1800px";
            window.scrollTo(0, 320);
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            ScrollOffset = window.scrollY;
            const ScrolledRect = Backdrop.getBoundingClientRect();
            ScrollStable = ScrollOffset >= 200
                && Math.abs(InitialRect.top - ScrolledRect.top) <= 0.5
                && Math.abs(InitialRect.left - ScrolledRect.left) <= 0.5;
        } finally {
            window.scrollTo(0, 0);
            Body.style.minHeight = OriginalMinHeight;
            Root.style.scrollBehavior = OriginalScrollBehavior;
        }

        // Force the tag observer to process a real DOM class mutation.
        Hero.classList.add("SmokeGradientProbe");
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        Hero.classList.remove("SmokeGradientProbe");

        const Inspect = Selector => {
            const Element = document.querySelector(Selector);
            if (!Element) return { exists: false };
            const Style = getComputedStyle(Element);
            return {
                exists: true,
                compositorLayer: Element.dataset.storyGradientCompositorLayer || "",
                backgroundImage: Style.backgroundImage,
                renderedByGlobalModule: Element.dataset.storyGradientRendered === "global-module",
                nativeGradient: IsGradient(Style.backgroundImage)
            };
        };

        const Surfaces = [...document.querySelectorAll(
                ".TopBar, .BrandMark, .TopActions .UiButton, .HomeHero, .HomeHeroGlow, " +
                ".HomeActions .PrimaryButton, .HomeActions .SecondaryButton, .StatCard"
            )]
            .filter(Element => Element !== document.documentElement && Element !== Backdrop)
            .map(Element => {
                const Style = getComputedStyle(Element);
                const BeforeStyle = getComputedStyle(Element, "::before");
                const AfterStyle = getComputedStyle(Element, "::after");
                const GradientLayers = [];
                if (IsGradient(Style.backgroundImage)) {
                    GradientLayers.push({
                        kind: "background",
                        managed: Element.dataset.storyGradientCompositor === "global-module",
                        willChange: Style.willChange
                    });
                }
                if (IsGradient(BeforeStyle.backgroundImage)) {
                    GradientLayers.push({
                        kind: "before",
                        managed: Element.dataset.storyGradientBefore === "native",
                        willChange: BeforeStyle.willChange
                    });
                }
                if (IsGradient(AfterStyle.backgroundImage)) {
                    GradientLayers.push({
                        kind: "after",
                        managed: Element.dataset.storyGradientAfter === "native",
                        willChange: AfterStyle.willChange
                    });
                }
                return {
                    name: Element.id || String(Element.className || Element.tagName).toString().split(/\\s+/).slice(0, 2).join("."),
                    backgroundImage: Style.backgroundImage,
                    beforeBackgroundImage: BeforeStyle.backgroundImage,
                    afterBackgroundImage: AfterStyle.backgroundImage,
                    surfaceToken: Element.getAttribute("data-story-gradient") || "",
                    managed: Element.dataset.storyGradientManaged === "global-module",
                    compositorManaged: Element.dataset.storyGradientCompositor === "global-module",
                    willChange: Style.willChange,
                    renderedByGlobalModule: Element.dataset.storyGradientRendered === "global-module",
                    gradientLayers: GradientLayers,
                    nativeGradient: GradientLayers.length > 0
                };
            });

        const RequiredGroups = [
            [".TopBar", "top bar"],
            [".BrandMark", "brand mark"],
            [".TopActions .UiButton", "top navigation buttons"],
            [".HomeHero", "hero board"],
            [".HomeHeroGlow", "radial hero glow"],
            [".HomeActions .PrimaryButton", "primary action buttons"],
            [".HomeActions .SecondaryButton", "secondary action buttons"],
            [".StatCard", "stat cards"]
        ].map(([Selector, Label]) => {
            const Elements = [...document.querySelectorAll(Selector)];
            return {
                label: Label,
                count: Elements.length,
                native: Elements.length > 0 && Elements.every(Element => {
                    const Style = getComputedStyle(Element);
                    const Before = getComputedStyle(Element, "::before");
                    const After = getComputedStyle(Element, "::after");
                    const Layers = [];
                    if (IsGradient(Style.backgroundImage)) {
                        Layers.push({
                            managed: Element.dataset.storyGradientCompositor === "global-module",
                            willChange: Style.willChange
                        });
                    }
                    if (IsGradient(Before.backgroundImage)) {
                        Layers.push({
                            managed: Element.dataset.storyGradientBefore === "native",
                            willChange: Before.willChange
                        });
                    }
                    if (IsGradient(After.backgroundImage)) {
                        Layers.push({
                            managed: Element.dataset.storyGradientAfter === "native",
                            willChange: After.willChange
                        });
                    }
                    return Element.dataset.storyGradientRendered !== "global-module"
                        && Element.dataset.storyGradientManaged === "global-module"
                        && Layers.length > 0
                        && Layers.every(Layer => Layer.managed
                            && Layer.willChange.split(",").map(Value => Value.trim()).includes("opacity")
                            && !Layer.willChange.split(",").map(Value => Value.trim()).includes("transform"));
                })
            };
        });

        return {
            theme: Body.dataset.storyGradientTheme || "",
            globalModule: GlobalModuleRuntime,
            rasterizedElements: window.GlobalModule.gradients.rasterizedElements(),
            backdrop: {
                position: BackdropStyle.position,
                backgroundImage: BackdropStyle.backgroundImage,
                transform: BackdropStyle.transform,
                willChange: BackdropStyle.willChange,
                scrollStable: ScrollStable,
                scrollOffset: ScrollOffset
            },
            hero: Inspect(".HomeHero"),
            glow: Inspect(".HomeHeroGlow"),
            primaryButton: Inspect(".HomeActions .PrimaryButton"),
            statCard: Inspect(".StatCard"),
            surfaces: Surfaces,
            requiredGroups: RequiredGroups
        };
    });

    if (Result.theme !== "home") {
        throw new Error("Gradient stability fixture did not load the Home theme.");
    }
    if (Result.hero.compositorLayer !== "after") {
        throw new Error("The hero must isolate its gradient on a dedicated pseudo surface: "
            + JSON.stringify(Result.hero.compositorLayer));
    }
    if (Result.globalModule.version !== "2.4.6"
        || Result.globalModule.startupMarker !== "11"
        || Result.globalModule.cssImports !== 1
        || Result.globalModule.scriptImports !== 1
        || Result.globalModule.backdropCount !== 1
        || !Result.globalModule.repairAvailable) {
        throw new Error("GlobalModule did not load and initialize exactly once on the Home page: "
            + JSON.stringify(Result.globalModule));
    }
    if (Result.rasterizedElements !== 0 || !Result.surfaces.length) {
        throw new Error("Home surfaces must stay on native CSS gradients: " + JSON.stringify({
            cached: Result.rasterizedElements,
            surfaces: Result.surfaces
        }));
    }
    const UntaggedNativeSurfaces = Result.surfaces.filter(Surface =>
        Surface.nativeGradient && !Surface.managed
    );
    if (UntaggedNativeSurfaces.length || Result.globalModule.taggedGradientElements < 1
        || Result.globalModule.discoveredGradientElements < 1
        || Result.globalModule.compositedGradientElements < 1) {
        throw new Error("GlobalModule did not discover every main-page CSS gradient: "
            + JSON.stringify({ untagged: UntaggedNativeSurfaces, runtime: Result.globalModule }));
    }
    const UncachedNativeSurfaces = Result.surfaces.filter(Surface =>
        Surface.nativeGradient && (
            !Surface.managed
            || !Surface.gradientLayers.length
            || Surface.gradientLayers.some(Layer => !Layer.managed
                || !Layer.willChange.split(",").map(Value => Value.trim()).includes("opacity")
                || Layer.willChange.split(",").map(Value => Value.trim()).includes("transform"))
        )
    );
    if (UncachedNativeSurfaces.length) {
        throw new Error("GlobalModule failed to retain one or more homepage gradient surfaces in the compositor: "
            + JSON.stringify(UncachedNativeSurfaces));
    }
    const TransformPromotedSurfaces = Result.surfaces.filter(Surface =>
        Surface.willChange.split(",").map(Value => Value.trim()).includes("transform")
        || Surface.gradientLayers.some(Layer => Layer.willChange.split(",").map(Value => Value.trim()).includes("transform"))
    );
    if (TransformPromotedSurfaces.length) {
        throw new Error("Individual homepage gradient surfaces must use opacity compositor hints, not transform promotion: "
            + JSON.stringify(TransformPromotedSurfaces));
    }
    if (Result.surfaces.some(Surface => Surface.surfaceToken
        && !/^token-\d{3}$/.test(Surface.surfaceToken))) {
        throw new Error("GlobalModule overwrote authored data-story-gradient surface tokens: "
            + JSON.stringify(Result.surfaces.filter(Surface => Surface.surfaceToken)));
    }
    for (const Surface of Result.surfaces) {
        if (Surface.renderedByGlobalModule || !Surface.nativeGradient) {
            throw new Error("A tagged home-page gradient was replaced or lost: " + JSON.stringify(Surface));
        }
    }
    for (const Group of Result.requiredGroups) {
        if (!Group.native) {
            throw new Error("Home native CSS gradient missing for " + Group.label + ": " + JSON.stringify(Group));
        }
    }
    if (Result.backdrop.position !== "fixed"
        || Result.backdrop.transform === "none"
        || !Result.backdrop.willChange.split(",").map(Value => Value.trim()).includes("transform")) {
        throw new Error("Home gradient backdrop is not held on its dedicated compositor layer.");
    }
    if (!/(?:linear|radial)-gradient\s*\(/i.test(Result.backdrop.backgroundImage)) {
        throw new Error("Home shared backdrop should remain its original native CSS gradient.");
    }
    if (!Result.backdrop.scrollStable) {
        throw new Error("Home gradient backdrop shifted during document scrolling: " + JSON.stringify(Result.backdrop));
    }

    const DynamicGradientCoverage = await Page.evaluate(async () => {
        const WaitForPaint = () => new Promise(resolve =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const Style = document.createElement("style");
        Style.textContent = ".SmokePseudoGradient::before{content:\" \";display:block;width:20px;height:20px;background-image:linear-gradient(45deg,#123456,#654321)}";
        document.head.appendChild(Style);

        const Inline = document.createElement("div");
        Inline.id = "SmokeInlineGradient";
        Inline.style.backgroundImage = "linear-gradient(45deg, #123456, #654321)";
        document.body.appendChild(Inline);
        await WaitForPaint();
        const InlineInitial = {
            managed: Inline.dataset.storyGradientManaged === "global-module",
            compositorManaged: Inline.dataset.storyGradientCompositor === "global-module",
            backgroundImage: getComputedStyle(Inline).backgroundImage,
            willChange: getComputedStyle(Inline).willChange
        };
        Inline.style.backgroundImage = "radial-gradient(circle, #123456, #654321)";
        await WaitForPaint();
        const InlineUpdated = {
            managed: Inline.dataset.storyGradientManaged === "global-module",
            compositorManaged: Inline.dataset.storyGradientCompositor === "global-module",
            backgroundImage: getComputedStyle(Inline).backgroundImage,
            willChange: getComputedStyle(Inline).willChange
        };

        const Pseudo = document.createElement("div");
        Pseudo.id = "SmokePseudoGradient";
        Pseudo.className = "SmokePseudoGradient";
        document.body.appendChild(Pseudo);
        await WaitForPaint();
        const PseudoResult = {
            managed: Pseudo.dataset.storyGradientManaged === "global-module",
            beforeTag: Pseudo.dataset.storyGradientBefore === "native",
            beforeWillChange: getComputedStyle(Pseudo, "::before").willChange,
            backgroundImage: getComputedStyle(Pseudo, "::before").backgroundImage
        };
        Inline.remove();
        Pseudo.remove();
        Style.remove();
        return { inlineInitial: InlineInitial, inlineUpdated: InlineUpdated, pseudo: PseudoResult };
    });
    if (!DynamicGradientCoverage.inlineInitial.managed
        || !DynamicGradientCoverage.inlineInitial.compositorManaged
        || !DynamicGradientCoverage.inlineUpdated.managed
        || !DynamicGradientCoverage.inlineUpdated.compositorManaged
        || !DynamicGradientCoverage.pseudo.managed
        || !DynamicGradientCoverage.pseudo.beforeTag
        || !DynamicGradientCoverage.inlineInitial.willChange.split(",").map(Value => Value.trim()).includes("opacity")
        || !DynamicGradientCoverage.pseudo.beforeWillChange.split(",").map(Value => Value.trim()).includes("opacity")) {
        throw new Error("GlobalModule missed a newly inserted, inline-updated, or pseudo-element gradient: "
            + JSON.stringify(DynamicGradientCoverage));
    }

    const OriginalScrollState = await Page.evaluate(() => ({
        scrollBehavior: document.documentElement.style.scrollBehavior,
        minHeight: document.body.style.minHeight
    }));
    const HomeViewport = Page.viewportSize();
    const BackgroundClip = {
        x: Math.max(0, HomeViewport.width - 80),
        y: Math.max(0, HomeViewport.height - 80),
        width: 24,
        height: 24
    };
    let ReferenceBackgroundPatch = null;
    const BackgroundPatchChecks = [];
    const GradientPatchTargets = [
        { selector: ".TopBar", x: 18, y: 5, width: 16, height: 8 },
        { selector: ".BrandMark", x: 4, y: 18, width: 6, height: 6 },
        { selector: ".TopActions .UiButton:first-child", x: 4, y: 16, width: 8, height: 8 },
        { selector: ".HomeHero", x: 7, y: 7, width: 12, height: 12 },
        { selector: ".HomeActions .PrimaryButton", x: 4, y: 16, width: 8, height: 8 },
        { selector: ".StatCard:first-child", x: 6, y: 6, width: 12, height: 12 }
    ];
    const ReferenceSurfaceSnapshots = new Map();
    const GradientSurfaceChecks = [];
    const HeroSeamPatchChecks = [];
    try {
        await Page.evaluate(() => {
            document.documentElement.style.scrollBehavior = "auto";
            document.body.style.minHeight = "1800px";
            window.scrollTo(0, 0);
        });
        await Page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        // Capture the topbar and main UI only after the vertical scrollbar has
        // appeared, so before/after clips use exactly the same layout viewport.
        await Page.mouse.move(1435, 5);
        for (const Target of GradientPatchTargets) {
            const Rect = await Page.locator(Target.selector).first().boundingBox();
            if (!Rect) continue;
            const Clip = {
                x: Math.floor(Rect.x + Target.x),
                y: Math.floor(Rect.y + Target.y),
                width: Target.width,
                height: Target.height
            };
            ReferenceSurfaceSnapshots.set(Target.selector,
                await Page.screenshot({ clip: Clip, animations: "disabled" }));
        }
        ReferenceBackgroundPatch = await Page.screenshot({ clip: BackgroundClip, animations: "disabled" });
        const InitialHeroRect = await Page.locator(".HomeHero").boundingBox();
        if (!InitialHeroRect) throw new Error("Home hero bounds unavailable for seam-pixel capture.");
        const HeroSeamClip = {
            x: Math.floor(InitialHeroRect.x + InitialHeroRect.width * 0.5),
            y: Math.floor(InitialHeroRect.y + InitialHeroRect.height * 0.51),
            width: 72,
            height: 16
        };
        const ReferenceHeroSeamPatch = await Page.screenshot({ clip: HeroSeamClip, animations: "disabled" });
        for (const Offset of [80, 160, 240, 320, 400, 480, 560]) {
            await Page.evaluate(async ScrollOffset => {
                window.scrollTo(0, ScrollOffset);
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            }, Offset);
            const Patch = await Page.screenshot({ clip: BackgroundClip, animations: "disabled" });
            const Stable = Patch.equals(ReferenceBackgroundPatch);
            BackgroundPatchChecks.push({ scrollY: Offset, identicalPixels: Stable });
            if (!Stable) {
                throw new Error("The fixed home gradient changed visually while scrolling at "
                    + Offset + "px (background patch at viewport " + JSON.stringify(BackgroundClip) + ").");
            }
        }
        await Page.evaluate(() => window.scrollTo(0, 0));
        await Page.evaluate(() => new Promise(resolve =>
            requestAnimationFrame(() => requestAnimationFrame(resolve))));
        for (const Offset of [48, 96, 144, 192, 240, 288, 320]) {
            await Page.evaluate(async ScrollOffset => {
                window.scrollTo(0, ScrollOffset);
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            }, Offset);
            const HeroRect = await Page.locator(".HomeHero").boundingBox();
            if (!HeroRect) throw new Error("Home hero bounds unavailable at scroll " + Offset);
            const SeamClip = {
                x: Math.floor(HeroRect.x + HeroRect.width * 0.5),
                y: Math.floor(HeroRect.y + HeroRect.height * 0.51),
                width: 72,
                height: 16
            };
            const SeamPatch = await Page.screenshot({ clip: SeamClip, animations: "disabled" });
            const Identical = ReferenceHeroSeamPatch.equals(SeamPatch);
            HeroSeamPatchChecks.push({ scrollY: Offset, identicalPixels: Identical });
            if (!Identical) {
                throw new Error("Homepage hero gradient seam pixels changed during scroll at "
                    + Offset + "px: " + JSON.stringify({ before: HeroSeamClip, after: SeamClip }));
            }
        }
        await Page.evaluate(() => window.scrollTo(0, 0));
        await Page.evaluate(() => new Promise(resolve =>
            requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await Page.screenshot({ path: "browser-artifacts/main-home-1768x831-isolated-gradient-layer.png" });
        for (const Target of GradientPatchTargets) {
            const Reference = ReferenceSurfaceSnapshots.get(Target.selector);
            if (!Reference) continue;
            const Rect = await Page.locator(Target.selector).first().boundingBox();
            if (!Rect) throw new Error("Gradient surface disappeared after scrolling: " + Target.selector);
            const Clip = {
                x: Math.floor(Rect.x + Target.x),
                y: Math.floor(Rect.y + Target.y),
                width: Target.width,
                height: Target.height
            };
            const AfterScroll = await Page.screenshot({ clip: Clip, animations: "disabled" });
            const Identical = Reference.equals(AfterScroll);
            GradientSurfaceChecks.push({ selector: Target.selector, identicalPixels: Identical });
            if (!Identical) {
                throw new Error("A text-free home-page gradient patch changed pixels after scrolling: "
                    + JSON.stringify({ selector: Target.selector, clip: Clip }));
            }
        }
        await Page.evaluate(async () => {
            window.scrollTo(0, 96);
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        });
        await Page.screenshot({ path: "browser-artifacts/main-home-1768x831-scroll-96.png" });
        await Page.evaluate(() => window.scrollTo(0, 0));
    } finally {
        await Page.evaluate(Original => {
            window.scrollTo(0, 0);
            document.body.style.minHeight = Original.minHeight;
            document.documentElement.style.scrollBehavior = Original.scrollBehavior;
        }, OriginalScrollState);
    }
    // Hover is a common source of page flashes. Home controls must retain their
    // native hover-state gradients rather than switching renderers.
    for (const Selector of [".TopActions .UiButton", ".HomeActions .PrimaryButton", ".HomeActions .SecondaryButton"]) {
        const Target = Page.locator(Selector).first();
        await Target.hover();
        const State = await Target.evaluate(Element => ({
            hovered: Element.matches(":hover"),
            rendered: Element.dataset.storyGradientRendered === "global-module",
            backgroundImage: getComputedStyle(Element).backgroundImage
        }));
        if (!State.hovered || State.rendered || !/(?:linear|radial|conic)-gradient\s*\(/i.test(State.backgroundImage)) {
            throw new Error("Home native gradient changed during hover for " + Selector + ": " + JSON.stringify(State));
        }
    }
    return {
        ...Result,
        backgroundPatchChecks: BackgroundPatchChecks,
        gradientSurfaceChecks: GradientSurfaceChecks,
        heroSeamPatchChecks: HeroSeamPatchChecks,
        testedViewport: { width: 1768, height: 831 }
    };
}

async function InspectMainHeaderLayout(Page, BaseUrl) {
    await Page.setViewportSize({ width: 1280, height: 820 });
    await Page.goto(BaseUrl + "/__main-first-paint", { waitUntil: "domcontentloaded", timeout: 30000 });
    await Page.waitForFunction(
        () => typeof window.GlobalModule?.gradients?.repair === "function",
        null,
        { timeout: 10000 }
    );

    const Layout = await Page.evaluate(() => {
        const Header = document.querySelector("#App > .TopBar");
        const Brand = Header?.querySelector(":scope > .Brand");
        const Tagline = Brand?.querySelector(".BrandSub");
        const Nav = Header?.querySelector(":scope > .TopActions");
        if (!Header || !Brand || !Tagline || !Nav) {
            return { ok: false, error: "A required header element is missing." };
        }
        const Rect = Element => {
            const Value = Element.getBoundingClientRect();
            return {
                left: Value.left,
                right: Value.right,
                top: Value.top,
                bottom: Value.bottom,
                width: Value.width,
                height: Value.height
            };
        };
        const TaglineStyle = getComputedStyle(Tagline);
        const BrandRect = Rect(Brand);
        const TaglineRect = Rect(Tagline);
        const NavRect = Rect(Nav);
        const Buttons = [...Nav.querySelectorAll(":scope > .UiButton")].map(Button => ({
            text: (Button.innerText || "").trim().replace(/\s+/g, " "),
            rect: Rect(Button)
        }));
        return {
            ok: true,
            viewportWidth: window.innerWidth,
            taglineText: Tagline.textContent.trim(),
            taglineDisplay: TaglineStyle.display,
            taglineWhiteSpace: TaglineStyle.whiteSpace,
            taglineClientWidth: Tagline.clientWidth,
            taglineScrollWidth: Tagline.scrollWidth,
            brand: BrandRect,
            tagline: TaglineRect,
            nav: NavRect,
            navButtons: Buttons,
            documentScrollWidth: document.documentElement.scrollWidth,
            documentClientWidth: document.documentElement.clientWidth
        };
    });

    if (!Layout.ok) throw new Error("Home header layout probe failed: " + Layout.error);
    const ExpectedTagline = "Cross out the sentence. Rewrite what happens.";
    if (Layout.taglineText !== ExpectedTagline
        || Layout.taglineDisplay === "none"
        || Layout.tagline.width < 250
        || Layout.taglineScrollWidth > Layout.taglineClientWidth + 1
        || Layout.tagline.right > Layout.brand.right + 1
        || Layout.tagline.top < Layout.brand.top) {
        throw new Error("The 1280px header tagline is hidden or clipped: " + JSON.stringify(Layout));
    }
    if (Layout.nav.top < Layout.brand.bottom - 1) {
        throw new Error("The 1280px navigation row overlaps the full brand/tagline row: " + JSON.stringify(Layout));
    }
    if (Layout.documentScrollWidth > Layout.documentClientWidth + 1
        || Layout.navButtons.some(Button =>
            Button.rect.left < Layout.nav.left - 1
            || Button.rect.right > Layout.nav.right + 1
        )) {
        throw new Error("The 1280px navigation overflows its available row: " + JSON.stringify(Layout));
    }

    await Page.screenshot({ path: "browser-artifacts/main-header-1280.png", fullPage: true });
    return Layout;
}

async function InspectShellGradientStability(Page, BaseUrl) {
    await Page.goto(BaseUrl + "/__shell-gradient-fixture", { waitUntil: "domcontentloaded", timeout: 30000 });
    await Page.waitForFunction(
        () => typeof window.GlobalModule?.gradients?.rasterizedElements === "function",
        null,
        { timeout: 10000 }
    );

    const Result = await Page.evaluate(async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const Backdrop = document.getElementById("StoryGlobalGradientBackdrop");
        const Loader = document.getElementById("StoryShellLoading");
        const Frame = document.getElementById("StoryShellFrame");
        const BackdropStyle = Backdrop ? getComputedStyle(Backdrop) : null;
        const LoaderStyle = Loader ? getComputedStyle(Loader) : null;
        const FrameStyle = Frame ? getComputedStyle(Frame) : null;
        return {
            shellPresent: Boolean(document.getElementById("StoryShellRoot")),
            rasterizedElements: window.GlobalModule.gradients.rasterizedElements(),
            backdropPosition: BackdropStyle?.position || "",
            backdropTransform: BackdropStyle?.transform || "",
            backdropWillChange: BackdropStyle?.willChange || "",
            loaderBackgroundImage: LoaderStyle?.backgroundImage || "",
            loaderRenderedByGlobalModule: Loader?.dataset.storyGradientRendered === "global-module",
            frameBackgroundImage: FrameStyle?.backgroundImage || "",
            frameRenderedByGlobalModule: Frame?.dataset.storyGradientRendered === "global-module",
            frameCompositorManaged: Frame?.dataset.storyGradientCompositor === "global-module",
            frameWillChange: FrameStyle?.willChange || ""
        };
    });

    if (!Result.shellPresent) throw new Error("Shell fixture did not load the Story Shell root.");
    if (Result.rasterizedElements !== 0) {
        throw new Error("Shell surfaces were rasterized after first paint: " + Result.rasterizedElements);
    }
    if (Result.backdropPosition !== "fixed" || Result.backdropTransform === "none"
        || !Result.backdropWillChange.split(",").map(Value => Value.trim()).includes("transform")) {
        throw new Error("Shell gradient backdrop is not held on its dedicated compositor layer.");
    }
    if (!Result.frameCompositorManaged
        || !Result.frameWillChange.split(",").map(Value => Value.trim()).includes("opacity")) {
        throw new Error("The iframe page surface is not retained as a GlobalModule compositor backing: "
            + JSON.stringify({ managed: Result.frameCompositorManaged, willChange: Result.frameWillChange }));
    }
    for (const Name of ["loader", "frame"]) {
        const Background = Name === "loader" ? Result.loaderBackgroundImage : Result.frameBackgroundImage;
        const Rendered = Name === "loader" ? Result.loaderRenderedByGlobalModule : Result.frameRenderedByGlobalModule;
        if (!/(?:linear|radial)-gradient\s*\(/i.test(Background)) {
            throw new Error("Shell native gradient missing: " + Name);
        }
        if (Rendered) throw new Error("Shell gradient was replaced by a GlobalModule PNG: " + Name);
    }
    return Result;
}


async function InspectAuthGradientStability(Page, BaseUrl) {
    await Page.goto(BaseUrl + "/__auth-gradient-fixture", { waitUntil: "domcontentloaded", timeout: 30000 });
    await Page.waitForFunction(
        () => document.body?.classList.contains("AccountPage")
            && typeof window.GlobalModule?.gradients?.repair === "function",
        null,
        { timeout: 10000 }
    );

    const ReadState = () => Page.evaluate(() => {
        const IsGradient = Value => String(Value || "").toLowerCase().includes("gradient(");
        const Root = document.documentElement;
        const Backdrop = document.querySelector("body > #StoryGlobalGradientBackdrop");
        const Card = document.querySelector(".AccountCard");
        const Tabs = [...document.querySelectorAll(".AccountTabs .AccountTab")];
        const Controls = ["#RegisterTab", "#LoginTab", "#AccountSubmit", "#SaveServerButton", "#SmokeSavedAccountButton"]
            .map(Selector => {
                const Element = document.querySelector(Selector);
                if (!Element) return { selector: Selector, exists: false };
                const Background = getComputedStyle(Element).backgroundImage;
                return {
                    selector: Selector,
                    exists: true,
                    rendered: Element.dataset.storyGradientRendered === "global-module",
                    backgroundImage: Background,
                    nativeGradient: IsGradient(Background)
                };
            });
        const RasterizedBackgrounds = [...document.querySelectorAll("*")].filter(Element =>
            Element.dataset.storyGradientRendered === "global-module"
            || getComputedStyle(Element).backgroundImage.includes("data:image/png")
        ).length;
        const Inspect = Element => {
            const Background = getComputedStyle(Element).backgroundImage;
            return {
                name: Element.id || Element.className || Element.tagName,
                rendered: Element.dataset.storyGradientRendered === "global-module",
                backgroundImage: Background,
                nativeGradient: IsGradient(Background)
            };
        };
        return {
            theme: Root.dataset.storyGradient || "",
            rootBackgroundImage: getComputedStyle(Root).backgroundImage,
            backdropCount: document.querySelectorAll("#StoryGlobalGradientBackdrop").length,
            backdrop: Backdrop ? {
                ...Inspect(Backdrop),
                position: getComputedStyle(Backdrop).position,
                transform: getComputedStyle(Backdrop).transform,
                willChange: getComputedStyle(Backdrop).willChange
            } : null,
            card: Card ? {
                ...Inspect(Card),
                width: Card.clientWidth,
                height: Card.clientHeight
            } : null,
            tabs: Tabs.map(Inspect),
            controls: Controls,
            rasterizedBackgrounds: RasterizedBackgrounds,
            rasterizedElements: window.GlobalModule.gradients.rasterizedElements(),
            inlineThemeVariables: [
                "--story-gradient-base",
                "--story-global-gradient-image",
                "--story-global-gradient-size",
                "--story-global-gradient-position"
            ].filter(Property => Root.style.getPropertyValue(Property))
        };
    });

    const Initial = await ReadState();
    if (Initial.theme !== "account") throw new Error("Auth page did not select its account gradient theme.");
    if (Initial.backdropCount !== 1 || !Initial.backdrop
        || !Initial.backdrop.nativeGradient
        || Initial.backdrop.position !== "fixed"
        || Initial.backdrop.transform === "none"
        || !Initial.backdrop.willChange.split(",").map(Value => Value.trim()).includes("transform")
        || Initial.backdrop.rendered) {
        throw new Error("Auth shared backdrop is missing, unstable, or not native CSS: " + JSON.stringify(Initial.backdrop));
    }
    if (Initial.rootBackgroundImage !== "none" || Initial.inlineThemeVariables.length) {
        throw new Error("Auth page is painting a second root gradient or rewriting its CSS theme inline.");
    }
    if (!Initial.card || !Initial.card.nativeGradient || Initial.card.rendered
        || Initial.card.width <= 0 || Initial.card.height <= 0) {
        throw new Error("Auth card did not retain its native CSS gradient: " + JSON.stringify(Initial.card));
    }
    if (Initial.tabs.length !== 2 || Initial.tabs.some(Tab => !Tab.nativeGradient || Tab.rendered)) {
        throw new Error("Auth tabs did not retain their native CSS gradients: " + JSON.stringify(Initial.tabs));
    }
    if (Initial.rasterizedElements !== 0 || Initial.rasterizedBackgrounds !== 0) {
        throw new Error("Auth gradients were converted to image overrides: " + JSON.stringify({
            rasterizedElements: Initial.rasterizedElements,
            rasterizedBackgrounds: Initial.rasterizedBackgrounds
        }));
    }

    const HoverChecks = [];
    for (const Selector of ["#RegisterTab", "#LoginTab", "#AccountSubmit", "#SaveServerButton", "#SmokeSavedAccountButton"]) {
        const Target = Page.locator(Selector);
        if (!(await Target.count().catch(() => 0))) continue;
        if (!(await Target.isVisible().catch(() => false))) continue;
        await Target.hover();
        await Page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const State = await Target.evaluate(Element => {
            const Background = getComputedStyle(Element).backgroundImage;
            return {
                rendered: Element.dataset.storyGradientRendered === "global-module",
                backgroundImage: Background,
                nativeGradient: String(Background || "").toLowerCase().includes("gradient(")
            };
        });
        if (State.rendered || State.backgroundImage.includes("data:image/png")) {
            throw new Error("Auth gradient was replaced during hover (" + Selector + "): " + JSON.stringify(State));
        }
        if (State.backgroundImage !== "none" && !State.nativeGradient) {
            throw new Error("Auth control lost its native CSS gradient during hover (" + Selector + "): " + JSON.stringify(State));
        }
        HoverChecks.push({ selector: Selector, ...State });
    }

    const ResizeChecks = [];
    for (const Viewport of [{ width: 1120, height: 820 }, { width: 860, height: 720 }, { width: 1440, height: 1000 }]) {
        await Page.setViewportSize(Viewport);
        await Page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const State = await ReadState();
        if (State.rasterizedElements !== 0 || State.rasterizedBackgrounds !== 0
            || !State.backdrop?.nativeGradient || !State.card?.nativeGradient
            || State.tabs.some(Tab => !Tab.nativeGradient)) {
            throw new Error("Auth native gradients changed during viewport resize: " + JSON.stringify({
                viewport: Viewport,
                rasterizedElements: State.rasterizedElements,
                rasterizedBackgrounds: State.rasterizedBackgrounds,
                backdrop: State.backdrop,
                card: State.card,
                tabs: State.tabs
            }));
        }
        ResizeChecks.push({ viewport: Viewport, rasterizedBackgrounds: State.rasterizedBackgrounds });
    }

    return { initial: Initial, hoverChecks: HoverChecks, resizeChecks: ResizeChecks };
}

async function InspectGameGradientCoverage(Page, BaseUrl) {
    await Page.goto(BaseUrl + "/__game-gradient-fixture", { waitUntil: "domcontentloaded", timeout: 30000 });
    await Page.waitForFunction(
        () => window.GlobalModule?.version === "2.4.5"
            && document.documentElement.dataset.storyGradientTagger === "10",
        null,
        { timeout: 10000 }
    );

    const Result = await Page.evaluate(async () => {
        const WaitForPaint = () => new Promise(resolve =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const Style = document.createElement("style");
        Style.textContent = [
            "body.GamePage .SmokeSubmenuGradient{background-image:linear-gradient(135deg,#19334a,#10151f)}",
            "body.GamePage .SmokeSubmenuGradient .BranchChoice::before{content:' ';display:block;width:12px;height:12px;background-image:radial-gradient(circle,#fff,#123456)}"
        ].join("\n");
        document.head.appendChild(Style);

        const Scene = document.createElement("div");
        Scene.className = "GameScene SceneTheme-fromville";
        Scene.innerHTML = '<div class="SceneAtmosphere"></div><div class="SceneGeometry"></div>';
        document.body.appendChild(Scene);

        const Submenu = document.createElement("section");
        Submenu.className = "BranchPanel SmokeSubmenuGradient";
        Submenu.innerHTML = '<div class="BranchChoices"><button class="BranchChoice">First route</button></div>';
        document.body.appendChild(Submenu);
        await WaitForPaint();

        const Choice = Submenu.querySelector(".BranchChoice");
        const SceneBefore = getComputedStyle(Scene, "::before");
        const SceneAfter = getComputedStyle(Scene, "::after");
        const Atmosphere = Scene.querySelector(".SceneAtmosphere");
        const AtmosphereBackgroundImage = Atmosphere ? getComputedStyle(Atmosphere).backgroundImage : "";
        const ChoiceBefore = getComputedStyle(Choice, "::before");
        const State = {
            isGamePage: document.body.classList.contains("GamePage"),
            scene: {
                managed: Scene.dataset.storyGradientManaged === "global-module",
                before: Scene.dataset.storyGradientBefore === "native",
                after: Scene.dataset.storyGradientAfter === "native",
                beforeImage: SceneBefore.backgroundImage,
                afterImage: SceneAfter.backgroundImage,
                atmosphereImage: AtmosphereBackgroundImage,
                beforeWillChange: SceneBefore.willChange,
                afterWillChange: SceneAfter.willChange
            },
            submenu: {
                managed: Submenu.dataset.storyGradientManaged === "global-module",
                compositorManaged: Submenu.dataset.storyGradientCompositor === "global-module",
                willChange: getComputedStyle(Submenu).willChange,
                backgroundImage: getComputedStyle(Submenu).backgroundImage
            },
            choice: {
                managed: Choice.dataset.storyGradientManaged === "global-module",
                before: Choice.dataset.storyGradientBefore === "native",
                beforeImage: ChoiceBefore.backgroundImage,
                beforeWillChange: ChoiceBefore.willChange
            }
        };
        Scene.remove();
        Submenu.remove();
        Style.remove();
        return State;
    });

    const HasOpacityCache = Value => Value.split(",").map(Item => Item.trim()).includes("opacity");
    if (!Result.isGamePage
        || !Result.scene.managed || !Result.scene.before || !Result.scene.after
        || !/(?:linear|radial)-gradient\s*\(/i.test(Result.scene.beforeImage)
        || !/(?:linear|radial)-gradient\s*\(/i.test(Result.scene.afterImage)
        || !(/radial-gradient\s*\(/i.test(Result.scene.beforeImage)
            || /radial-gradient\s*\(/i.test(Result.scene.afterImage))
        || !/(?:linear|radial)-gradient\s*\(/i.test(Result.scene.atmosphereImage)
        || !/radial-gradient\s*\(/i.test(Result.scene.atmosphereImage)
        || !HasOpacityCache(Result.scene.beforeWillChange)
        || !HasOpacityCache(Result.scene.afterWillChange)
        || !Result.submenu.managed || !Result.submenu.compositorManaged
        || !HasOpacityCache(Result.submenu.willChange)
        || !/(?:linear|radial)-gradient\s*\(/i.test(Result.submenu.backgroundImage)
        || !Result.choice.managed || !Result.choice.before
        || !/radial-gradient\s*\(/i.test(Result.choice.beforeImage)
        || !HasOpacityCache(Result.choice.beforeWillChange)) {
        throw new Error("GlobalModule missed a gameplay scene or submenu gradient: " + JSON.stringify(Result));
    }
    return Result;
}

async function InspectChapterMapGradientPersistence(Page, BaseUrl) {
    await Page.goto(BaseUrl + "/__levels-gradient-fixture", { waitUntil: "domcontentloaded", timeout: 30000 });
    await Page.waitForFunction(
        () => typeof window.GlobalModule?.gradients?.applySurfaces === "function",
        null,
        { timeout: 10000 }
    );
    await Page.addScriptTag({ path: path.join(Root, "levels.js") });

    const Result = await Page.evaluate(async () => {
        window.GetWorld = (Data, WorldId) => Data.worlds.find(World => World.id === WorldId);
        window.GetWorldStages = (Data, WorldId) => Object.values(Data.stages)
            .filter(Stage => Stage.worldId === WorldId)
            .sort((A, B) => A.levelNumber - B.levelNumber);
        window.IsWorldUnlocked = (Save, WorldId) => Save.unlockedWorlds.includes(WorldId);
        window.IsStageUnlocked = (Save, StageId) => Save.unlockedStages.includes(StageId);
        window.GetStageStars = (Save, StageId) => Number(Save.stars[StageId] || 0);
        window.EscapeText = Value => String(Value ?? "").replace(/[&<>"']/g, Character => ({
            "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
        })[Character]);
        window.StoryNavigate = () => {};

        LevelPageState.Data = {
            worlds: [
                { id: "world-one", number: 1, name: "World One", shortName: "ONE", theme: "fromville", description: "First test world." },
                { id: "world-two", number: 2, name: "World Two", shortName: "TWO", theme: "anime", description: "Second test world." }
            ],
            stages: {
                "stage-1": { id: "stage-1", worldId: "world-one", levelNumber: 1, name: "First stage", difficulty: "Normal", par: 3, objective: "Objective one", threat: "Threat one", survivalRule: "Survival one" },
                "stage-2": { id: "stage-2", worldId: "world-one", levelNumber: 2, name: "Second stage", difficulty: "Hard", par: 4, objective: "Objective two", threat: "Threat two", survivalRule: "Survival two" },
                "stage-3": { id: "stage-3", worldId: "world-one", levelNumber: 3, name: "Third stage", difficulty: "Normal", par: 3, objective: "Objective three", threat: "Threat three", survivalRule: "Survival three" },
                "stage-11": { id: "stage-11", worldId: "world-two", levelNumber: 11, name: "Fourth stage", difficulty: "Hard", par: 5, objective: "Objective four", threat: "Threat four", survivalRule: "Survival four" },
                "stage-12": { id: "stage-12", worldId: "world-two", levelNumber: 12, name: "Fifth stage", difficulty: "Normal", par: 3, objective: "Objective five", threat: "Threat five", survivalRule: "Survival five" }
            }
        };
        LevelPageState.Save = {
            unlockedWorlds: ["world-one", "world-two"],
            unlockedStages: ["stage-1", "stage-2", "stage-3", "stage-11", "stage-12"],
            stars: {},
            currentStage: "stage-1"
        };
        LevelPageState.SelectedWorldId = "world-one";
        LevelPageState.SelectedStageId = "stage-1";
        RenderWorldRail();
        RenderSelectedWorld();

        const Root = document.getElementById("SelectedWorld");
        const InitialNodes = {
            panel: Root.querySelector(".ChapterGamePanel"),
            route: Root.querySelector("[data-stage-route]"),
            mapArea: Root.querySelector(".StageMapArea"),
            briefing: Root.querySelector("#StageBriefing"),
            firstNode: Root.querySelector('[data-stage-node="stage-1"]'),
            secondNode: Root.querySelector('[data-stage-node="stage-2"]'),
            firstTab: document.querySelector('[data-world-id="world-one"]'),
            secondTab: document.querySelector('[data-world-id="world-two"]')
        };
        const WaitForPaint = () => new Promise(resolve =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const Same = (Selector, Node) => Boolean(Node && Root.querySelector(Selector) === Node);
        const InitialGradient = getComputedStyle(InitialNodes.firstNode).backgroundImage;
        const InitialStageNodeBackgroundImage = getComputedStyle(InitialNodes.firstNode).backgroundImage;
        const InitialMapBackgroundImage = getComputedStyle(InitialNodes.mapArea).backgroundImage;
        const PageBackdrop = document.getElementById("StoryGlobalGradientBackdrop");
        const InitialPageBackdropImage = PageBackdrop ? getComputedStyle(PageBackdrop).backgroundImage : "";

        Root.querySelector('[data-stage-node="stage-2"]').click();
        await WaitForPaint();
        const AfterStageSelect = {
            selectedId: LevelPageState.SelectedStageId,
            panelStable: Same(".ChapterGamePanel", InitialNodes.panel),
            routeStable: Same("[data-stage-route]", InitialNodes.route),
            mapAreaStable: Same(".StageMapArea", InitialNodes.mapArea),
            briefingStable: Same("#StageBriefing", InitialNodes.briefing),
            firstNodeStable: Same('[data-stage-node="stage-1"]', InitialNodes.firstNode),
            secondNodeStable: Same('[data-stage-node="stage-2"]', InitialNodes.secondNode),
            nativeGradientUnchanged: getComputedStyle(InitialNodes.firstNode).backgroundImage === InitialGradient
        };

        Root.querySelector('[data-stage-node="stage-3"]').click();
        await WaitForPaint();
        const ThirdStageSelectKeepsNodes = Same('[data-stage-node="stage-1"]', InitialNodes.firstNode)
            && Same('[data-stage-node="stage-2"]', InitialNodes.secondNode);

        document.querySelector('[data-world-id="world-two"]').click();
        await WaitForPaint();
        const AfterWorldSelect = {
            selectedWorldId: LevelPageState.SelectedWorldId,
            panelStable: Same(".ChapterGamePanel", InitialNodes.panel),
            routeStable: Same("[data-stage-route]", InitialNodes.route),
            mapAreaStable: Same(".StageMapArea", InitialNodes.mapArea),
            briefingStable: Same("#StageBriefing", InitialNodes.briefing),
            tabsStable: document.querySelector('[data-world-id="world-one"]') === InitialNodes.firstTab
                && document.querySelector('[data-world-id="world-two"]') === InitialNodes.secondTab,
            previousWorldNodesRemoved: !Root.querySelector('[data-stage-node="stage-1"]'),
            nextWorldNodesPresent: Boolean(Root.querySelector('[data-stage-node="stage-11"]'))
                && Boolean(Root.querySelector('[data-stage-node="stage-12"]')),
            currentStageGradient: getComputedStyle(Root.querySelector('[data-stage-node="stage-11"]')).backgroundImage,
            mapBackgroundImage: getComputedStyle(InitialNodes.mapArea).backgroundImage
        };

        return {
            afterStageSelect: AfterStageSelect,
            thirdStageSelectKeepsNodes: ThirdStageSelectKeepsNodes,
            afterWorldSelect: AfterWorldSelect,
            initialMapBackgroundImage: InitialMapBackgroundImage,
            initialPageBackdropImage: InitialPageBackdropImage,
            initialStageNodeBackgroundImage: InitialStageNodeBackgroundImage,
            rasterizedElements: window.GlobalModule.gradients.rasterizedElements()
        };
    });

    for (const [Name, Value] of Object.entries(Result.afterStageSelect)) {
        if (Name === "selectedId" ? Value !== "stage-2" : !Value) {
            throw new Error("Chapter-map stage selection replaced a gradient-bearing node (" + Name + "): " + JSON.stringify(Result));
        }
    }
    const IsGradient = Value => /(?:linear|radial)-gradient\s*\(/i.test(String(Value || ""));
    if (!IsGradient(Result.initialMapBackgroundImage)
        || !IsGradient(Result.initialPageBackdropImage)
        || !IsGradient(Result.initialStageNodeBackgroundImage)
        || !IsGradient(Result.afterWorldSelect.currentStageGradient)
        || !IsGradient(Result.afterWorldSelect.mapBackgroundImage)) {
        throw new Error("A chapter-map iframe background gradient is missing: " + JSON.stringify({
            initialMapBackgroundImage: Result.initialMapBackgroundImage,
            initialPageBackdropImage: Result.initialPageBackdropImage,
            afterWorldMapBackgroundImage: Result.afterWorldSelect.mapBackgroundImage,
            initialStageNodeBackgroundImage: Result.initialStageNodeBackgroundImage,
            afterWorldStageNodeBackgroundImage: Result.afterWorldSelect.currentStageGradient
        }));
    }
    if (!Result.thirdStageSelectKeepsNodes
        || !Object.entries(Result.afterWorldSelect).every(([Name, Value]) => Name === "selectedWorldId"
            ? Value === "world-two" : Name === "currentStageGradient"
                ? IsGradient(Value)
                : Name === "mapBackgroundImage" ? IsGradient(Value) : Boolean(Value))
        || Result.rasterizedElements !== 0) {
        throw new Error("Chapter-map world switching did not preserve shared gradient surfaces: " + JSON.stringify(Result));
    }
    return Result;
}

async function InspectChapterEndingGradientPersistence(Page, BaseUrl) {
    await Page.goto(BaseUrl + "/__game-gradient-fixture", { waitUntil: "domcontentloaded", timeout: 30000 });
    await Page.waitForFunction(
        () => typeof window.GlobalModule?.gradients?.repair === "function",
        null,
        { timeout: 10000 }
    );
    await Page.addScriptTag({ path: path.join(Root, "dialog.js") });

    const Result = await Page.evaluate(async () => {
        window.EscapeText = Value => String(Value ?? "").replace(/[&<>"']/g, Character => ({
            "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
        })[Character]);
        window.Delay = () => Promise.resolve();
        World = {
            number: 1, name: "First chapter", shortName: "FIRST",
            theme: "fromville", chapterEnding: "First chapter ending text."
        };
        Stage = { levelNumber: 1, name: "First stage", theme: "fromville" };

        await ShowChapterComplete();
        const Scene = document.querySelector("#ChapterArt .GameScene");
        const Overlay = document.getElementById("ChapterOverlay");
        const Before = getComputedStyle(Scene, "::before").backgroundImage;
        const After = getComputedStyle(Scene, "::after").backgroundImage;

        World = {
            number: 2, name: "Second chapter", shortName: "SECOND",
            theme: "anime", chapterEnding: "Second chapter ending text."
        };
        Stage = { levelNumber: 11, name: "Second stage", theme: "anime" };
        await ShowChapterComplete();

        const CurrentScene = document.querySelector("#ChapterArt .GameScene");
        return {
            sceneNodePreserved: CurrentScene === Scene,
            overlayNodePreserved: document.getElementById("ChapterOverlay") === Overlay,
            chapterTitleUpdated: document.getElementById("ChapterTitle").textContent === "Second chapter",
            chapterTextUpdated: document.getElementById("ChapterText").textContent === "Second chapter ending text.",
            sceneClassUpdated: CurrentScene.classList.contains("SceneTheme-anime")
                && CurrentScene.classList.contains("SceneMode-chapter"),
            beforeGradientNative: /(?:linear|radial|conic)-gradient\s*\(/i.test(getComputedStyle(CurrentScene, "::before").backgroundImage),
            afterGradientNative: /(?:linear|radial|conic)-gradient\s*\(/i.test(getComputedStyle(CurrentScene, "::after").backgroundImage),
            initialGradientsWereNative: /(?:linear|radial|conic)-gradient\s*\(/i.test(Before)
                && /(?:linear|radial|conic)-gradient\s*\(/i.test(After),
            rasterizedElements: window.GlobalModule.gradients.rasterizedElements()
        };
    });

    if (Object.entries(Result).some(([Name, Value]) => Name === "rasterizedElements"
        ? Value !== 0 : !Value)) {
        throw new Error("Chapter-ending gradient artwork was replaced or lost during rerender: " + JSON.stringify(Result));
    }
    return Result;
}

async function InspectRegisteredSurfaceStability(Page, BaseUrl) {
    await Page.goto(BaseUrl + "/__surface-gradient-fixture", { waitUntil: "domcontentloaded", timeout: 30000 });
    await Page.waitForFunction(
        () => typeof window.GlobalModule?.gradients?.registerSurface === "function"
            && document.getElementById("SocialChatPane")?.dataset.storyGradientSurfaceReady === "true",
        null,
        { timeout: 10000 }
    );

    const Result = await Page.evaluate(async () => {
        const IsGradient = Value => String(Value || "").toLowerCase().includes("gradient(");
        const Pane = document.getElementById("SocialChatPane");
        const Empty = document.getElementById("SocialChatEmpty");
        const ReadSurface = Element => ({
            ready: Element?.dataset.storyGradientSurfaceReady === "true",
            backgroundImage: Element ? getComputedStyle(Element).backgroundImage : "",
            inlineBackgroundImage: Element?.style.backgroundImage || "",
            rendered: Element?.dataset.storyGradientRendered === "global-module"
        });
        const Existing = {
            chat: ReadSurface(Pane),
            empty: ReadSurface(Empty)
        };
        if (!Existing.chat.ready || !Existing.empty.ready
            || !IsGradient(Existing.chat.backgroundImage)
            || !IsGradient(Existing.empty.backgroundImage)) {
            throw new Error("Registered Social chat surfaces were not painted with native CSS gradients: " + JSON.stringify(Existing));
        }

        const Registered = window.GlobalModule.gradients.registerSurface("chromium-gradient-probe", {
            backgroundColor: "#19120e",
            layers: [
                { type: "linear", angle: 90, stops: [
                    { at: 0, color: "#111111" },
                    { at: 1, color: "#333333" }
                ] },
                { type: "radial", x: 0.25, y: 0.3, radiusScale: 0.35, stops: [
                    { at: 0, color: "rgba(255,255,255,.24)" },
                    { at: 1, color: "rgba(0,0,0,0)" }
                ] }
            ]
        });
        if (!Registered) throw new Error("The gradient engine rejected a valid multi-layer surface.");

        const Probe = document.createElement("div");
        Probe.id = "ChromiumGradientProbe";
        Probe.dataset.storyGradientSurface = "chromium-gradient-probe";
        Probe.style.backgroundImage = "linear-gradient(45deg, #123456, #654321)";
        const OriginalImage = Probe.style.backgroundImage;
        document.body.appendChild(Probe);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const Applied = ReadSurface(Probe);
        if (!Applied.ready || !Applied.inlineBackgroundImage.includes("linear-gradient")
            || !Applied.inlineBackgroundImage.includes("radial-gradient")
            || Applied.inlineBackgroundImage.includes("url(")) {
            throw new Error("Registered multi-layer surfaces must stay native CSS: " + JSON.stringify(Applied));
        }

        const StableImage = Probe.style.backgroundImage;
        Probe.classList.add("gradient-engine-interaction-probe");
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const AfterClass = Probe.style.backgroundImage;
        Probe.appendChild(document.createElement("span"));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const AfterChild = Probe.style.backgroundImage;
        if (AfterClass !== StableImage || AfterChild !== StableImage) {
            throw new Error("A class or child mutation rewrote an unchanged registered surface.");
        }

        Probe.removeAttribute("data-story-gradient-surface");
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const Restored = {
            ready: Probe.dataset.storyGradientSurfaceReady === "true",
            backgroundImage: Probe.style.backgroundImage
        };
        if (Restored.ready || Restored.backgroundImage !== OriginalImage) {
            throw new Error("Removing a surface registration did not restore its original inline background: " + JSON.stringify({
                restored: Restored,
                original: OriginalImage
            }));
        }

        return {
            existing: Existing,
            applied: Applied,
            interactionStable: AfterClass === StableImage && AfterChild === StableImage,
            restored: Restored,
            rasterizedElements: window.GlobalModule.gradients.rasterizedElements()
        };
    });

    if (!Result.interactionStable || Result.rasterizedElements !== 0) {
        throw new Error("Native surface engine changed a background or created a rasterized layer: " + JSON.stringify(Result));
    }
    return Result;
}

(async () => {
    const Browser = await chromium.launch({ headless: true });
    const { server: PreviewServer, url: PreviewUrl } = await StartStaticPreviewServer();
    await fs.mkdir("browser-artifacts", { recursive: true });

    try {
        const Page = await Browser.newPage({
            viewport: { width: 1440, height: 1000 },
            deviceScaleFactor: 1
        });
        const PaintState = await InspectMainFirstPaint(Page, PreviewUrl);
        await Page.screenshot({ path: "browser-artifacts/main-first-paint.png", fullPage: true });

        const StabilityPage = await Browser.newPage({
            viewport: { width: 1440, height: 1000 },
            deviceScaleFactor: 1
        });
        let GradientStability;
        try {
            GradientStability = await InspectMainGradientStability(StabilityPage, PreviewUrl);
            await StabilityPage.screenshot({ path: "browser-artifacts/main-globalmodule-gradient-stability.png", fullPage: true });
        } catch (CaughtError) {
            await StabilityPage.screenshot({ path: "browser-artifacts/main-gradient-failure.png", fullPage: true });
            const Diagnostics = await StabilityPage.evaluate(() => ({
                theme: document.body?.dataset.storyGradientTheme || "",
                rasterizedElements: window.GlobalModule?.gradients?.rasterizedElements?.() ?? -1,
                surfaces: [...document.querySelectorAll(
                ".TopBar, .BrandMark, .TopActions .UiButton, .HomeHero, .HomeHeroGlow, " +
                ".HomeActions .PrimaryButton, .HomeActions .SecondaryButton, .StatCard"
            )]
                    .filter(Element => Element !== document.documentElement && Element.id !== "StoryGlobalGradientBackdrop")
                    .map(Element => {
                    const Style = getComputedStyle(Element);
                    const Rect = Element.getBoundingClientRect();
                    return {
                        name: Element.id || String(Element.className || Element.tagName).toString().split(/\s+/).slice(0, 2).join("."),
                        backgroundImage: Style.backgroundImage,
                        rendered: Element.dataset.storyGradientRendered === "global-module",
                        display: Style.display,
                        width: Math.round(Rect.width),
                        height: Math.round(Rect.height)
                    };
                })
            }));
            await fs.writeFile("browser-artifacts/main-gradient-failure.json", JSON.stringify({
                message: CaughtError?.message || String(CaughtError),
                diagnostics: Diagnostics
            }, null, 2));
            throw new Error((CaughtError?.message || String(CaughtError)) + " | gradient diagnostics: " + JSON.stringify(Diagnostics));
        }

        const HeaderLayoutPage = await Browser.newPage({
            viewport: { width: 1280, height: 820 },
            deviceScaleFactor: 1
        });
        const MainHeaderLayout = await InspectMainHeaderLayout(HeaderLayoutPage, PreviewUrl);

        const ShellStabilityPage = await Browser.newPage({
            viewport: { width: 1440, height: 1000 },
            deviceScaleFactor: 1
        });
        const ShellGradientStability = await InspectShellGradientStability(ShellStabilityPage, PreviewUrl);
        await ShellStabilityPage.screenshot({ path: "browser-artifacts/shell-native-gradient-stability.png", fullPage: true });

        const AuthStabilityPage = await Browser.newPage({
            viewport: { width: 1440, height: 1000 },
            deviceScaleFactor: 1
        });
        const AuthGradientStability = await InspectAuthGradientStability(AuthStabilityPage, PreviewUrl);
        await AuthStabilityPage.screenshot({ path: "browser-artifacts/auth-single-native-gradient-backdrop.png", fullPage: true });

        const SurfaceStabilityPage = await Browser.newPage({
            viewport: { width: 1440, height: 1000 },
            deviceScaleFactor: 1
        });
        const GameGradientStability = await InspectGameGradientCoverage(SurfaceStabilityPage, PreviewUrl);
        await SurfaceStabilityPage.screenshot({ path: "browser-artifacts/game-native-gradient-compositor.png", fullPage: true });

        const ChapterMapGradientPersistence = await InspectChapterMapGradientPersistence(SurfaceStabilityPage, PreviewUrl);
        const ChapterEndingGradientPersistence = await InspectChapterEndingGradientPersistence(SurfaceStabilityPage, PreviewUrl);

        const RegisteredSurfaceStability = await InspectRegisteredSurfaceStability(SurfaceStabilityPage, PreviewUrl);
        await SurfaceStabilityPage.screenshot({ path: "browser-artifacts/registered-native-gradient-surfaces.png", fullPage: true });

        const LivePage = await Browser.newPage({
            viewport: { width: 1440, height: 1000 },
            deviceScaleFactor: 1
        });
        await LivePage.goto("https://www.storyrewritegame.com/auth.html", {
            waitUntil: "domcontentloaded",
            timeout: 30000
        });
        await LivePage.screenshot({ path: "browser-artifacts/live-auth.png", fullPage: true });
        const LiveBackground = await LivePage.evaluate(() => {
            const Backdrop = document.getElementById("StoryGlobalGradientBackdrop");
            if (!Backdrop) return null;
            const Style = getComputedStyle(Backdrop);
            return {
                backgroundImage: Style.backgroundImage,
                backgroundColor: Style.backgroundColor
            };
        });
        if (!LiveBackground || !LiveBackground.backgroundImage || LiveBackground.backgroundImage === "none") {
            throw new Error("Live auth page is missing its shared gradient backdrop.");
        }

        const Results = {
            mainFirstPaint: PaintState,
            mainHeaderLayout: MainHeaderLayout,
            mainGradientStability: GradientStability,
            shellGradientStability: ShellGradientStability,
            authGradientStability: AuthGradientStability,
            registeredSurfaceStability: RegisteredSurfaceStability,
            gameGradientStability: GameGradientStability,
            chapterMapGradientPersistence: ChapterMapGradientPersistence,
            chapterEndingGradientPersistence: ChapterEndingGradientPersistence,
            liveAuthBackdrop: LiveBackground
        };
        await fs.writeFile("browser-artifacts/results.json", JSON.stringify(Results, null, 2));
        console.log(JSON.stringify(Results, null, 2));
    } finally {
        await new Promise(Resolve => PreviewServer.close(Resolve));
        await Browser.close();
    }
})().catch(Error => {
    console.error(Error);
    process.exit(1);
});
