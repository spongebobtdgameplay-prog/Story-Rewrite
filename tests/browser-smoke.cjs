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
    await Page.goto(BaseUrl + "/__main-first-paint", { waitUntil: "domcontentloaded", timeout: 30000 });
    await Page.waitForFunction(
        () => typeof window.GlobalModule?.gradients?.rasterizedElements === "function",
        null,
        { timeout: 10000 }
    );

    const Result = await Page.evaluate(async () => {
        const Hero = document.querySelector(".HomeHero");
        const Backdrop = document.getElementById("StoryGlobalGradientBackdrop");
        if (!Hero) throw new Error("Home hero is missing.");
        if (!Backdrop) throw new Error("Home global gradient backdrop is missing.");

        // Class mutations make the GlobalModule observer revisit this surface.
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
            statCard: Inspect(".StatCard")
        };
    });

    if (Result.theme !== "home") {
        throw new Error("Gradient stability fixture did not load the Home theme.");
    }
    if (Result.rasterizedElements !== 0) {
        throw new Error("Home gradients were rasterized after first paint: " + Result.rasterizedElements);
    }
    if (Result.backdrop.position !== "fixed"
        || Result.backdrop.transform === "none"
        || !Result.backdrop.willChange.split(",").map(Value => Value.trim()).includes("transform")) {
        throw new Error("Home gradient backdrop is not held on its dedicated compositor layer.");
    }
    if (!Result.backdrop.scrollStable) {
        throw new Error("Home gradient backdrop shifted during document scrolling: " + JSON.stringify(Result.backdrop));
    }
    for (const Name of ["hero", "glow", "primaryButton", "statCard"]) {
        const Surface = Result[Name];
        if (!Surface?.exists || !/(?:linear|radial)-gradient\s*\(/i.test(Surface.backgroundImage)) {
            throw new Error("Home gradient was not kept as native CSS: " + Name);
        }
        if (Surface.renderedByGlobalModule) {
            throw new Error("Home gradient was replaced by a GlobalModule PNG: " + Name);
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
    await Page.waitForFunction(
        () => {
            const Menu = document.querySelector(".AccountTabs");
            return Menu && /(?:linear|radial)-gradient\s*\(/i.test(getComputedStyle(Menu, "::before").backgroundImage);
        },
        null,
        { timeout: 10000 }
    );

    const Result = await Page.evaluate(async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const Root = document.documentElement;
        const RootStyle = getComputedStyle(Root);
        const Backdrop = document.querySelector("body > #StoryGlobalGradientBackdrop");
        const BackdropStyle = Backdrop ? getComputedStyle(Backdrop) : null;
        const Card = document.querySelector(".AccountCard");
        const CardStyle = Card ? getComputedStyle(Card) : null;
        const Menu = document.querySelector(".AccountTabs");
        const MenuStyle = Menu ? getComputedStyle(Menu) : null;
        const MenuIndicatorStyle = Menu ? getComputedStyle(Menu, "::before") : null;
        const ActiveTab = document.querySelector(".AccountTab.Active");
        const ActiveTabStyle = ActiveTab ? getComputedStyle(ActiveTab) : null;
        const CriticalStyle = document.getElementById("StoryCriticalAccountBackdrop");
        return {
            theme: Root.dataset.storyGradient || "",
            backdropCount: document.querySelectorAll("#StoryGlobalGradientBackdrop").length,
            rootBackgroundImage: RootStyle.backgroundImage,
            rootBackgroundColor: RootStyle.backgroundColor,
            backdropBackgroundImage: BackdropStyle?.backgroundImage || "",
            backdropPosition: BackdropStyle?.position || "",
            backdropTransform: BackdropStyle?.transform || "",
            backdropWillChange: BackdropStyle?.willChange || "",
            cardBackgroundImage: CardStyle?.backgroundImage || "",
            cardRenderedByGlobalModule: Card?.dataset.storyGradientRendered === "global-module",
            cardSurfaceReady: Card?.dataset.storyGradientSurfaceReady === "true",
            menuIndicatorBackgroundImage: MenuIndicatorStyle?.backgroundImage || "",
            menuIndicatorTransform: MenuIndicatorStyle?.transform || "",
            menuIndicatorWillChange: MenuIndicatorStyle?.willChange || "",
            menuRenderedByGlobalModule: Menu?.dataset.storyGradientRendered === "global-module",
            activeTabBackgroundImage: ActiveTabStyle?.backgroundImage || "",
            activeTabRenderedByGlobalModule: ActiveTab?.dataset.storyGradientRendered === "global-module",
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
    if (!/(?:radial|linear)-gradient\s*\(/i.test(Result.cardBackgroundImage)) {
        throw new Error("Auth card gradient was not kept as native CSS: " + Result.cardBackgroundImage);
    }
    if (Result.cardRenderedByGlobalModule || Result.cardSurfaceReady) {
        throw new Error("Auth outer card was converted into a GlobalModule PNG surface: " + JSON.stringify(Result));
    }
    if (!/(?:radial|linear)-gradient\s*\(/i.test(Result.menuIndicatorBackgroundImage)
        || Result.menuRenderedByGlobalModule
        || Result.activeTabRenderedByGlobalModule
        || Result.activeTabBackgroundImage.startsWith("url(")
        || !Result.menuIndicatorWillChange.split(",").map(Value => Value.trim()).includes("transform")) {
        throw new Error("Auth active-tab gradient is not owned by the persistent menu wrapper: " + JSON.stringify(Result));
    }
    if (Result.inlineThemeVariables.length) {
        throw new Error("GlobalModule rewrote the CSS-selected auth theme inline after first paint.");
    }

    // The menu wrapper owns one persistent gradient; clicking tabs only
    // translates that layer and never replaces the button's background.
    const TabSwitch = await Page.evaluate(async () => {
        const Menu = document.querySelector(".AccountTabs");
        const Register = document.getElementById("RegisterTab");
        const Login = document.getElementById("LoginTab");
        const InitialImage = getComputedStyle(Menu, "::before").backgroundImage;
        const RegisterTransform = getComputedStyle(Menu, "::before").transform;
        Register.classList.remove("Active");
        Login.classList.add("Active");
        Menu.dataset.activeTab = "login";
        await new Promise(resolve => setTimeout(resolve, 180));
        const LoginTransform = getComputedStyle(Menu, "::before").transform;
        const LoginState = {
            active: Login.classList.contains("Active"),
            buttonBackgroundImage: getComputedStyle(Login).backgroundImage,
            renderedByGlobalModule: Login.dataset.storyGradientRendered === "global-module",
            indicatorBackgroundImage: getComputedStyle(Menu, "::before").backgroundImage,
            indicatorTransform: LoginTransform
        };
        Login.classList.remove("Active");
        Register.classList.add("Active");
        Menu.dataset.activeTab = "register";
        await new Promise(resolve => setTimeout(resolve, 180));
        const RegisterState = {
            active: Register.classList.contains("Active"),
            buttonBackgroundImage: getComputedStyle(Register).backgroundImage,
            renderedByGlobalModule: Register.dataset.storyGradientRendered === "global-module",
            indicatorBackgroundImage: getComputedStyle(Menu, "::before").backgroundImage,
            indicatorTransform: getComputedStyle(Menu, "::before").transform
        };
        return {
            initialImage: InitialImage,
            registerTransform: RegisterTransform,
            loginTransform: LoginTransform,
            login: LoginState,
            register: RegisterState
        };
    });
    if (TabSwitch.login.indicatorBackgroundImage !== TabSwitch.initialImage
        || TabSwitch.register.indicatorBackgroundImage !== TabSwitch.initialImage
        || TabSwitch.login.indicatorTransform === TabSwitch.register.indicatorTransform
        || TabSwitch.login.buttonBackgroundImage.startsWith("url(")
        || TabSwitch.register.buttonBackgroundImage.startsWith("url(")
        || TabSwitch.login.renderedByGlobalModule
        || TabSwitch.register.renderedByGlobalModule) {
        throw new Error("Auth menu wrapper did not keep one stable gradient while switching tabs: " + JSON.stringify(TabSwitch));
    }

    await Page.waitForTimeout(200);
    await Page.setViewportSize({ width: 1120, height: 900 });
    await Page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const AfterResize = await Page.evaluate(() => {
        const Card = document.querySelector(".AccountCard");
        const Menu = document.querySelector(".AccountTabs");
        return {
            backdrop: getComputedStyle(document.querySelector("#StoryGlobalGradientBackdrop")).backgroundImage,
            card: getComputedStyle(Card).backgroundImage,
            cardRendered: Card.dataset.storyGradientRendered === "global-module",
            menuIndicator: getComputedStyle(Menu, "::before").backgroundImage,
            menuTransform: getComputedStyle(Menu, "::before").transform,
            menuRendered: Menu.dataset.storyGradientRendered === "global-module",
            buttonsRendered: [...Menu.querySelectorAll(".AccountTab")].some(Tab => Tab.dataset.storyGradientRendered === "global-module")
        };
    });
    if (AfterResize.backdrop !== Result.backdropBackgroundImage
        || AfterResize.card !== Result.cardBackgroundImage
        || AfterResize.cardRendered
        || AfterResize.menuIndicator !== Result.menuIndicatorBackgroundImage
        || AfterResize.menuTransform !== Result.menuIndicatorTransform
        || AfterResize.menuRendered
        || AfterResize.buttonsRendered) {
        throw new Error("Auth backdrop/card changed or wrapper-owned menu gradient was lost after resize: " + JSON.stringify({ before: Result, after: AfterResize }));
    }
    return { ...Result, afterResize: AfterResize };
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
        const GradientStability = await InspectMainGradientStability(StabilityPage, PreviewUrl);
        await StabilityPage.screenshot({ path: "browser-artifacts/main-native-gradient-stability.png", fullPage: true });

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
