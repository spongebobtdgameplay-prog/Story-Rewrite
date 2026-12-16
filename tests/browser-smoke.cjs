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
            if (Url.pathname === "/__main-first-paint" || Url.pathname === "/__shell-gradient-fixture" || Url.pathname === "/__auth-gradient-fixture") {
                const FixtureFile = Url.pathname === "/__shell-gradient-fixture"
                    ? "index.html"
                    : (Url.pathname === "/__auth-gradient-fixture" ? "auth.html" : "main.html");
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
            return {
                exists: true,
                backgroundImage: Style.backgroundImage,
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
    // Hold PNG decode to prove GlobalModule leaves native CSS gradients visible
    // until the cached replacement is fully decoded by the browser.
    await Page.addInitScript(() => {
        const NativeDecode = HTMLImageElement.prototype.decode;
        let ReleaseDecode;
        const DecodeGate = new Promise(resolve => { ReleaseDecode = resolve; });
        window.__releaseStoryGradientDecode = ReleaseDecode;
        HTMLImageElement.prototype.decode = function () {
            const Source = String(this.currentSrc || this.src || "");
            if (Source.startsWith("data:image/png;base64,")) {
                return DecodeGate.then(() => NativeDecode.call(this));
            }
            return NativeDecode.call(this);
        };
    });
    await Page.goto(BaseUrl + "/__main-first-paint", { waitUntil: "domcontentloaded", timeout: 30000 });
    await Page.waitForFunction(
        () => typeof window.GlobalModule?.gradients?.rasterizedElements === "function",
        null,
        { timeout: 10000 }
    );

    await Page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const BeforeDecode = await Page.evaluate(() => {
        const Surfaces = [...document.body.querySelectorAll("[data-story-gradient]")]
            .filter(Element => Element.id !== "StoryGlobalGradientBackdrop");
        return {
            count: Surfaces.length,
            surfaces: Surfaces.map(Element => ({
                name: Element.id || String(Element.className || Element.tagName).toString().split(/\\s+/).slice(0, 2).join("."),
                rendered: Element.dataset.storyGradientRendered === "global-module",
                backgroundImage: getComputedStyle(Element).backgroundImage
            }))
        };
    });
    if (!BeforeDecode.count || BeforeDecode.surfaces.some(Surface =>
        Surface.rendered || !/(?:linear|radial|conic)-gradient\\s*\\(/i.test(Surface.backgroundImage)
    )) {
        throw new Error("Main-page CSS gradients did not remain visible while cached PNGs were still decoding: " + JSON.stringify(BeforeDecode));
    }
    await Page.evaluate(() => window.__releaseStoryGradientDecode?.());
    await Page.waitForFunction(() => {
        const Surfaces = [...document.body.querySelectorAll("[data-story-gradient]")]
            .filter(Element => Element.id !== "StoryGlobalGradientBackdrop");
        return Surfaces.length > 0 && Surfaces.every(Element =>
            Element.dataset.storyGradientRendered === "global-module"
            && getComputedStyle(Element).backgroundImage.startsWith("url(")
        );
    }, null, { timeout: 15000 });

    const Result = await Page.evaluate(async () => {
        const Hero = document.querySelector(".HomeHero");
        const Backdrop = document.getElementById("StoryGlobalGradientBackdrop");
        if (!Hero) throw new Error("Home hero is missing.");
        if (!Backdrop) throw new Error("Home global gradient backdrop is missing.");

        // Trigger the observer scan after first paint, matching a real class
        // update on the home screen.
        Hero.classList.add("SmokeGradientProbe");
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

        const BackdropStyle = getComputedStyle(Backdrop);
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

        const Inspect = Selector => {
            const Element = document.querySelector(Selector);
            if (!Element) return { exists: false };
            const Style = getComputedStyle(Element);
            return {
                exists: true,
                backgroundImage: Style.backgroundImage,
                renderedByGlobalModule: Element.dataset.storyGradientRendered === "global-module"
            };
        };

        const Surfaces = [...document.querySelectorAll("[data-story-gradient]")]
            .filter(Element => Element !== document.documentElement && Element !== Backdrop)
            .map(Element => {
                const Style = getComputedStyle(Element);
                return {
                    name: Element.id || String(Element.className || Element.tagName).toString().split(/\s+/).slice(0, 2).join("."),
                    backgroundImage: Style.backgroundImage,
                    renderedByGlobalModule: Element.dataset.storyGradientRendered === "global-module"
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
                rendered: Elements.length > 0 && Elements.every(Element =>
                    Element.dataset.storyGradientRendered === "global-module"
                    && getComputedStyle(Element).backgroundImage.startsWith("url(")
                )
            };
        });

        return {
            theme: Body.dataset.storyGradientTheme || "",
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
    if (!Result.surfaces.length || Result.rasterizedElements < Result.surfaces.length) {
        throw new Error("GlobalModule did not rasterize every tagged main-page gradient surface: " + JSON.stringify({
            cached: Result.rasterizedElements,
            surfaces: Result.surfaces
        }));
    }
    for (const Surface of Result.surfaces) {
        if (!Surface.renderedByGlobalModule || !Surface.backgroundImage.startsWith("url(")) {
            throw new Error("A tagged home-page gradient surface was not synchronously cached: " + JSON.stringify(Surface));
        }
    }
    for (const Group of Result.requiredGroups) {
        if (!Group.rendered) {
            throw new Error("GlobalModule missed " + Group.label + ": " + JSON.stringify(Group));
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

    // Exercise hover-state changes. A prior cached frame may remain until the
    // replacement PNG is decoded; no surface may drop to a blank background.
    for (const Selector of [".TopActions .UiButton", ".HomeActions .PrimaryButton", ".HomeActions .SecondaryButton"]) {
        const Target = Page.locator(Selector).first();
        await Target.hover();
        const State = await Target.evaluate(Element => ({
            hovered: Element.matches(":hover"),
            rendered: Element.dataset.storyGradientRendered === "global-module",
            backgroundImage: getComputedStyle(Element).backgroundImage
        }));
        if (!State.hovered || !State.rendered || !State.backgroundImage.startsWith("url(")) {
            throw new Error("GlobalModule lost the cached home gradient on hover for " + Selector + ": " + JSON.stringify(State));
        }
    }
    return Result;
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
            frameRenderedByGlobalModule: Frame?.dataset.storyGradientRendered === "global-module"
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
            && typeof window.GlobalModule?.gradients?.rasterizedElements === "function",
        null,
        { timeout: 10000 }
    );
    // DOMContentLoaded runs after the deferred GlobalModule script. Auth's
    // linear-gradient controls and outer card must already be cached in that
    // first observable state, not after a later asynchronous image-decode frame.
    const InitialAuthCache = await Page.evaluate(() => {
        const Card = document.querySelector(".AccountCard");
        const Surfaces = [...document.querySelectorAll(".AccountCard [data-story-gradient]")];
        return {
            card: {
                rendered: Card?.dataset.storyGradientRendered === "global-module",
                backgroundImage: Card ? getComputedStyle(Card).backgroundImage : "",
                width: Card?.clientWidth || 0,
                height: Card?.clientHeight || 0
            },
            surfaces: Surfaces.map(Element => ({
                tag: Element.tagName,
                id: Element.id || "",
                className: typeof Element.className === "string" ? Element.className : "",
                rendered: Element.dataset.storyGradientRendered === "global-module",
                backgroundImage: getComputedStyle(Element).backgroundImage
            })),
            tabs: [...document.querySelectorAll(".AccountTabs .AccountTab")].map(Tab => ({
                id: Tab.id,
                rendered: Tab.dataset.storyGradientRendered === "global-module",
                backgroundImage: getComputedStyle(Tab).backgroundImage
            }))
        };
    });

    const Result = await Page.evaluate(() => {
        const Root = document.documentElement;
        const RootStyle = getComputedStyle(Root);
        const Backdrop = document.querySelector("body > #StoryGlobalGradientBackdrop");
        const BackdropStyle = Backdrop ? getComputedStyle(Backdrop) : null;
        const Card = document.querySelector(".AccountCard");
        const CardStyle = Card ? getComputedStyle(Card) : null;
        const Menu = document.querySelector(".AccountTabs");
        const MenuStyle = Menu ? getComputedStyle(Menu) : null;
        const MenuBefore = Menu ? getComputedStyle(Menu, "::before") : null;
        const Tabs = [...document.querySelectorAll(".AccountTabs .AccountTab")];
        const CriticalStyle = document.getElementById("StoryCriticalAccountBackdrop");
        return {
            theme: Root.dataset.storyGradient || "",
            backdropCount: document.querySelectorAll("#StoryGlobalGradientBackdrop").length,
            rootBackgroundImage: RootStyle.backgroundImage,
            backdropBackgroundImage: BackdropStyle?.backgroundImage || "",
            backdropPosition: BackdropStyle?.position || "",
            backdropTransform: BackdropStyle?.transform || "",
            backdropWillChange: BackdropStyle?.willChange || "",
            cardBackgroundImage: CardStyle?.backgroundImage || "",
            cardHeight: Card?.clientHeight || 0,
            cardRenderedByGlobalModule: Card?.dataset.storyGradientRendered === "global-module",
            cardSurfaceReady: Card?.dataset.storyGradientSurfaceReady === "true",
            menuBackgroundImage: MenuStyle?.backgroundImage || "",
            menuRenderedByGlobalModule: Menu?.dataset.storyGradientRendered === "global-module",
            menuBeforeBackgroundImage: MenuBefore?.backgroundImage || "",
            menuBeforeTransform: MenuBefore?.transform || "",
            menuBeforeWillChange: MenuBefore?.willChange || "",
            tabs: Tabs.map(Tab => ({
                id: Tab.id,
                active: Tab.classList.contains("Active"),
                backgroundImage: getComputedStyle(Tab).backgroundImage,
                rendered: Tab.dataset.storyGradientRendered === "global-module",
                coverDisplay: getComputedStyle(Tab, "::before").display,
                coverBackgroundColor: getComputedStyle(Tab, "::before").backgroundColor,
                coverTransform: getComputedStyle(Tab, "::before").transform,
                coverWillChange: getComputedStyle(Tab, "::before").willChange,
                transform: getComputedStyle(Tab).transform,
                willChange: getComputedStyle(Tab).willChange
            })),
            accountGradientSurfaces: [...document.querySelectorAll(".AccountCard [data-story-gradient]")].map(Element => ({
                tag: Element.tagName,
                id: Element.id || "",
                className: typeof Element.className === "string" ? Element.className : "",
                backgroundImage: getComputedStyle(Element).backgroundImage,
                rendered: Element.dataset.storyGradientRendered === "global-module"
            })),
            rasterizedElements: window.GlobalModule.gradients.rasterizedElements(),
            inlineThemeVariables: [
                "--story-gradient-base",
                "--story-global-gradient-image",
                "--story-global-gradient-size",
                "--story-global-gradient-position"
            ].filter(Property => Root.style.getPropertyValue(Property)),
            criticalUsesLateThemeTokens: /var\(\s*--story-gradient-auth-backdrop/.test(CriticalStyle?.textContent || "")
        };
    });

    if (Result.theme !== "account") throw new Error("Auth page did not select the account gradient theme.");
    if (Result.backdropCount !== 1) throw new Error("Auth page must contain exactly one shared gradient backdrop.");
    if (Result.rootBackgroundImage !== "none") {
        throw new Error("Auth page is painting a second gradient on the document root: " + Result.rootBackgroundImage);
    }
    if (Result.criticalUsesLateThemeTokens) {
        throw new Error("Auth critical CSS depends on theme variables declared by a later stylesheet.");
    }
    if (!/(?:radial|linear)-gradient\s*\(/i.test(Result.backdropBackgroundImage)) {
        throw new Error("Auth page is missing its native shared gradient backdrop.");
    }
    if (Result.backdropPosition !== "fixed" || Result.backdropTransform === "none"
        || !Result.backdropWillChange.split(",").map(Value => Value.trim()).includes("transform")) {
        throw new Error("Auth gradient backdrop is not stable on its compositor layer.");
    }
    if (!Result.cardRenderedByGlobalModule || !Result.cardBackgroundImage.startsWith("url(") || Result.cardSurfaceReady) {
        throw new Error("Auth outer card gradient was not synchronously cached by GlobalModule: " + JSON.stringify(Result));
    }
    if (!InitialAuthCache.card.rendered || !InitialAuthCache.card.backgroundImage.startsWith("url(")) {
        throw new Error("Auth outer card was not cached before DOMContentLoaded: " + JSON.stringify(InitialAuthCache.card));
    }
    if (InitialAuthCache.tabs.length !== 2 || !InitialAuthCache.tabs.every(Tab => Tab.rendered && Tab.backgroundImage.startsWith("url("))) {
        throw new Error("Auth tab gradients were not cached before DOMContentLoaded: " + JSON.stringify(InitialAuthCache.tabs));
    }
    if (!InitialAuthCache.surfaces.length || InitialAuthCache.surfaces.some(Surface =>
        !Surface.rendered || !Surface.backgroundImage.startsWith("url(")
    )) {
        throw new Error("An inner auth gradient surface missed GlobalModule's synchronous first scan: " + JSON.stringify(InitialAuthCache.surfaces));
    }
    if (Result.accountGradientSurfaces.length !== InitialAuthCache.surfaces.length
        || Result.accountGradientSurfaces.some(Surface => !Surface.rendered || !Surface.backgroundImage.startsWith("url("))) {
        throw new Error("Not every nested auth gradient remained owned by GlobalModule: " + JSON.stringify(Result.accountGradientSurfaces));
    }
    if (Result.tabs.length !== 2 || !Result.tabs.every(Tab => Tab.rendered && Tab.backgroundImage.startsWith("url("))) {
        throw new Error("GlobalModule did not keep both auth tab gradients cached before interaction: " + JSON.stringify(Result.tabs));
    }
    if (Result.tabs[0].backgroundImage !== Result.tabs[1].backgroundImage) {
        throw new Error("Auth tabs did not share the same pre-rendered gradient image: " + JSON.stringify(Result.tabs));
    }
    if (Result.tabs.filter(Tab => Tab.active).length !== 1
        || Result.tabs.some(Tab => Tab.active
            ? Tab.coverDisplay !== "none"
            : (Tab.coverDisplay !== "block"
                || Tab.coverBackgroundColor !== "rgb(22, 13, 9)"
                || Tab.coverTransform !== "none"
                || Tab.coverWillChange !== "auto"))) {
        throw new Error("Auth static inactive-tab cover is not stable: " + JSON.stringify(Result.tabs));
    }
    if (Result.menuRenderedByGlobalModule
        || Result.menuBeforeBackgroundImage !== "none"
        || Result.menuBeforeTransform !== "none"
        || Result.menuBeforeWillChange !== "auto"
        || Result.tabs.some(Tab => Tab.transform !== "none" || Tab.willChange !== "auto")) {
        throw new Error("Auth menu created an additional transformed gradient layer: " + JSON.stringify(Result));
    }
    if (Result.inlineThemeVariables.length) {
        throw new Error("GlobalModule rewrote the CSS-selected auth theme inline after first paint.");
    }

    // Toggle the actual tab classes while checking every animation frame.
    // Both buttons must retain their already-cached PNG throughout the switch.
    const TabSwitch = await Page.evaluate(async () => {
        const Register = document.getElementById("RegisterTab");
        const Login = document.getElementById("LoginTab");
        const ReadState = () => [...document.querySelectorAll(".AccountTabs .AccountTab")].map(Tab => ({
            id: Tab.id,
            active: Tab.classList.contains("Active"),
            backgroundImage: getComputedStyle(Tab).backgroundImage,
            rendered: Tab.dataset.storyGradientRendered === "global-module",
            coverDisplay: getComputedStyle(Tab, "::before").display,
            coverBackgroundColor: getComputedStyle(Tab, "::before").backgroundColor,
            coverTransform: getComputedStyle(Tab, "::before").transform,
            coverWillChange: getComputedStyle(Tab, "::before").willChange
        }));
        const Initial = ReadState();
        const CaptureFrames = async () => {
            const Frames = [];
            for (let Index = 0; Index < 3; Index++) {
                await new Promise(resolve => requestAnimationFrame(resolve));
                Frames.push(ReadState());
            }
            return Frames;
        };

        Register.classList.remove("Active");
        Login.classList.add("Active");
        const LoginFrames = await CaptureFrames();
        Login.classList.remove("Active");
        Register.classList.add("Active");
        const RegisterFrames = await CaptureFrames();
        return { initial: Initial, loginFrames: LoginFrames, registerFrames: RegisterFrames };
    });
    const InitialImages = Object.fromEntries(TabSwitch.initial.map(Tab => [Tab.id, Tab.backgroundImage]));
    for (const [Direction, Frames] of [["login", TabSwitch.loginFrames], ["register", TabSwitch.registerFrames]]) {
        for (const [FrameIndex, Frame] of Frames.entries()) {
            if (Frame.length !== 2 || Frame.some(Tab =>
                !Tab.rendered
                || Tab.backgroundImage !== InitialImages[Tab.id]
                || !Tab.backgroundImage.startsWith("url(")
            )) {
                throw new Error("Auth gradient cache changed on " + Direction + " switch frame " + FrameIndex + ": " + JSON.stringify(Frame));
            }
            const Active = Frame.filter(Tab => Tab.active);
            const Inactive = Frame.filter(Tab => !Tab.active);
            if (Active.length !== 1 || Active[0].coverDisplay !== "none"
                || Inactive.length !== 1
                || Inactive[0].coverDisplay !== "block"
                || Inactive[0].coverBackgroundColor !== "rgb(22, 13, 9)"
                || Inactive[0].coverTransform !== "none"
                || Inactive[0].coverWillChange !== "auto") {
                throw new Error("Auth static tab cover did not switch cleanly on " + Direction + " frame " + FrameIndex + ": " + JSON.stringify(Frame));
            }
        }
    }

    // Exercise real hover states and an inserted saved-account control.
    // Expanding the form also resizes the outer .AccountCard, which must remain
    // GlobalModule-owned while its synchronous snapshot is refreshed.
    const InteractionTargets = await Page.evaluate(async () => {
        document.getElementById("RegistrationDetails")?.classList.remove("Hidden");
        document.getElementById("ServerSetup")?.classList.remove("Hidden");

        const DynamicButton = document.createElement("button");
        DynamicButton.id = "SmokeSavedAccountButton";
        DynamicButton.className = "SecondaryButton SavedAccountButton";
        DynamicButton.type = "button";
        DynamicButton.textContent = "Smoke Account";
        document.getElementById("SavedAccountsList")?.appendChild(DynamicButton);

        const Card = document.querySelector(".AccountCard");
        const CardFrames = [];
        for (let Index = 0; Index < 4; Index++) {
            await new Promise(resolve => requestAnimationFrame(resolve));
            CardFrames.push({
                rendered: Card?.dataset.storyGradientRendered === "global-module",
                backgroundImage: Card ? getComputedStyle(Card).backgroundImage : "",
                width: Card?.clientWidth || 0,
                height: Card?.clientHeight || 0
            });
        }
        return {
            targets: [...document.querySelectorAll(".AccountCard button")].map(Button => ({
                id: Button.id,
                className: typeof Button.className === "string" ? Button.className : "",
                hasGradient: getComputedStyle(Button).backgroundImage.includes("gradient(")
                    || Button.dataset.storyGradientRendered === "global-module"
            })).filter(Button => Button.hasGradient || Button.id === "SmokeSavedAccountButton"),
            cardFrames: CardFrames
        };
    });

    if (!InteractionTargets.cardFrames.length || InteractionTargets.cardFrames.some(Frame =>
        !Frame.rendered || !Frame.backgroundImage.startsWith("url(") || Frame.width <= 0 || Frame.height <= 0
    )) {
        throw new Error("Auth outer card lost its synchronous gradient cache while the submenu expanded: " + JSON.stringify(InteractionTargets.cardFrames));
    }

    await Page.waitForFunction(() => {
        const TargetIds = ["RegisterTab","LoginTab","AccountSubmit","SaveServerButton","SmokeSavedAccountButton"];
        return TargetIds.every(Id => {
            const Button = document.getElementById(Id);
            return Button
                && Button.dataset.storyGradientRendered === "global-module"
                && getComputedStyle(Button).backgroundImage.startsWith("url(");
        });
    }, null, { timeout: 10000 });

    const HoverFrames = [];
    for (const Target of InteractionTargets.targets) {
        const Selector = Target.id ? "#" + Target.id : null;
        if (!Selector) continue;
        await Page.locator(Selector).hover();
        const Frames = await Page.evaluate(async Id => {
            const Button = document.getElementById(Id);
            const States = [];
            for (let Index = 0; Index < 3; Index++) {
                await new Promise(resolve => requestAnimationFrame(resolve));
                const Style = getComputedStyle(Button);
                States.push({
                    id: Id,
                    rendered: Button.dataset.storyGradientRendered === "global-module",
                    backgroundImage: Style.backgroundImage
                });
            }
            return States;
        }, Target.id);
        for (const State of Frames) {
            if (!State.rendered || !State.backgroundImage.startsWith("url(")) {
                throw new Error("GlobalModule lost the cached gradient during hover on " + Target.id + ": " + JSON.stringify(State));
            }
        }
        HoverFrames.push(...Frames);
    }

    await Page.setViewportSize({ width: 1120, height: 900 });
    await Page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const AfterResize = await Page.evaluate(() => {
        const Card = document.querySelector(".AccountCard");
        const Menu = document.querySelector(".AccountTabs");
        const Tabs = [...Menu.querySelectorAll(".AccountTab")];
        const Before = getComputedStyle(Menu, "::before");
        return {
            backdrop: getComputedStyle(document.querySelector("#StoryGlobalGradientBackdrop")).backgroundImage,
            card: getComputedStyle(Card).backgroundImage,
            cardRendered: Card.dataset.storyGradientRendered === "global-module",
            cardSize: { width: Card.clientWidth, height: Card.clientHeight },
            menuBefore: Before.backgroundImage,
            menuBeforeTransform: Before.transform,
            menuBeforeWillChange: Before.willChange,
            menuRendered: Menu.dataset.storyGradientRendered === "global-module",
            tabs: Tabs.map(Tab => ({
                id: Tab.id,
                backgroundImage: getComputedStyle(Tab).backgroundImage,
                rendered: Tab.dataset.storyGradientRendered === "global-module",
                active: Tab.classList.contains("Active"),
                coverDisplay: getComputedStyle(Tab, "::before").display,
                coverBackgroundColor: getComputedStyle(Tab, "::before").backgroundColor,
                coverTransform: getComputedStyle(Tab, "::before").transform,
                coverWillChange: getComputedStyle(Tab, "::before").willChange
            }))
        };
    });
    if (AfterResize.backdrop !== Result.backdropBackgroundImage
        || !AfterResize.cardRendered
        || !AfterResize.card.startsWith("url(")
        || AfterResize.cardSize.height <= Result.cardHeight
        || AfterResize.menuBefore !== "none"
        || AfterResize.menuBeforeTransform !== "none"
        || AfterResize.menuBeforeWillChange !== "auto"
        || AfterResize.menuRendered
        || AfterResize.tabs.length !== 2
        || AfterResize.tabs.some(Tab => !Tab.rendered || !Tab.backgroundImage.startsWith("url("))
        || AfterResize.tabs[0].backgroundImage !== AfterResize.tabs[1].backgroundImage
        || AfterResize.tabs.filter(Tab => Tab.active).length !== 1
        || AfterResize.tabs.some(Tab => Tab.active
            ? Tab.coverDisplay !== "none"
            : (Tab.coverDisplay !== "block"
                || Tab.coverBackgroundColor !== "rgb(22, 13, 9)"
                || Tab.coverTransform !== "none"
                || Tab.coverWillChange !== "auto"))) {
        throw new Error("Auth backdrop/card changed or dual-tab gradient caching was lost after resize: " + JSON.stringify({ before: Result, after: AfterResize }));
    }
    return { ...Result, tabSwitch: TabSwitch, afterResize: AfterResize };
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
        } catch (Error) {
            await StabilityPage.screenshot({ path: "browser-artifacts/main-gradient-failure.png", fullPage: true });
            const Diagnostics = await StabilityPage.evaluate(() => ({
                theme: document.body?.dataset.storyGradientTheme || "",
                rasterizedElements: window.GlobalModule?.gradients?.rasterizedElements?.() ?? -1,
                surfaces: [...document.querySelectorAll("[data-story-gradient]")]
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
                message: Error?.message || String(Error),
                diagnostics: Diagnostics
            }, null, 2));
            throw new Error((Error?.message || String(Error)) + " | gradient diagnostics: " + JSON.stringify(Diagnostics));
        }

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
        await AuthStabilityPage.screenshot({ path: "browser-artifacts/auth-single-gradient-backdrop.png", fullPage: true });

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
            mainGradientStability: GradientStability,
            shellGradientStability: ShellGradientStability,
            authGradientStability: AuthGradientStability,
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
