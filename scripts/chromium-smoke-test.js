#!/usr/bin/env node
"use strict";

// Real production-site browser diagnostics using the Chromium runtime hosted on this Render instance.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { statfsSync } = require("node:fs");
const { chromium: PlaywrightChromium } = require("playwright-core");
const ChromiumBinaryModule = require("@sparticuz/chromium");
const ChromiumBinary = ChromiumBinaryModule.default || ChromiumBinaryModule;

const PREFIX = "[CHROMIUM_TEST]";
const MIB = 1024 * 1024;
const BASE_URL = "https://www.storyrewritegame.com";
const TEST_USERNAME = String(process.env.CHROMIUM_TEST_USERNAME || "").trim();
const TEST_PASSWORD = String(process.env.CHROMIUM_TEST_PASSWORD || "");
const RUN_TIMEOUT_MS = 120000;
const CHROMIUM_PROFILE_DIR = path.join(os.tmpdir(), "story-rewrite-chromium-profile");

const CHROMIUM_RUN_LOCK_DIR = path.join(os.tmpdir(), "story-rewrite-chromium-test.lock");
let CHROMIUM_RUN_LOCK_TOKEN = null;

function IsProcessRunning(Pid) {
    if (!Number.isInteger(Pid) || Pid <= 0) return false;
    try {
        process.kill(Pid, 0);
        return true;
    } catch (Error) {
        return Error.code === "EPERM";
    }
}

function AcquireChromiumRunLock() {
    try {
        fs.mkdirSync(CHROMIUM_RUN_LOCK_DIR);
    } catch (Error) {
        if (Error.code !== "EEXIST") throw Error;

        let Owner;
        try {
            Owner = JSON.parse(fs.readFileSync(
                path.join(CHROMIUM_RUN_LOCK_DIR, "owner.json"),
                "utf8"
            ));
        } catch {
            return { ok: false, reason: "A Chromium test lock already exists." };
        }

        if (IsProcessRunning(Number(Owner.pid))) {
            return {
                ok: false,
                reason: "A Chromium test is already running on this Render instance.",
                startedAt: String(Owner.startedAt || "")
            };
        }

        try {
            fs.rmSync(CHROMIUM_RUN_LOCK_DIR, { recursive: true, force: true });
            fs.mkdirSync(CHROMIUM_RUN_LOCK_DIR);
        } catch {
            return { ok: false, reason: "Another Chromium test acquired the runner lock." };
        }
    }

    const Token = crypto.randomUUID();
    try {
        fs.writeFileSync(
            path.join(CHROMIUM_RUN_LOCK_DIR, "owner.json"),
            JSON.stringify({
                token: Token,
                pid: process.pid,
                startedAt: new Date().toISOString()
            }),
            { encoding: "utf8", flag: "wx", mode: 0o600 }
        );
    } catch (Error) {
        fs.rmSync(CHROMIUM_RUN_LOCK_DIR, { recursive: true, force: true });
        throw Error;
    }

    CHROMIUM_RUN_LOCK_TOKEN = Token;
    process.on("exit", ReleaseChromiumRunLock);
    return { ok: true };
}

function ReleaseChromiumRunLock() {
    if (!CHROMIUM_RUN_LOCK_TOKEN) return;
    try {
        const Owner = JSON.parse(fs.readFileSync(
            path.join(CHROMIUM_RUN_LOCK_DIR, "owner.json"),
            "utf8"
        ));
        if (Owner.token === CHROMIUM_RUN_LOCK_TOKEN) {
            fs.rmSync(CHROMIUM_RUN_LOCK_DIR, { recursive: true, force: true });
        }
    } catch {}
    CHROMIUM_RUN_LOCK_TOKEN = null;
}


function Log(Label, Data = {}) {
    process.stdout.write(PREFIX + " " + Label + " " + JSON.stringify(Data) + "\n");
}

function ReadNumber(FilePath) {
    try {
        const Value = fs.readFileSync(FilePath, "utf8").trim();
        if (!Value || Value === "max") return null;
        const NumberValue = Number(Value);
        return Number.isFinite(NumberValue) && NumberValue > 0 ? NumberValue : null;
    } catch {
        return null;
    }
}

function ReadCgroupResources() {
    let CpuCount = null;
    try {
        const [QuotaText, PeriodText] = fs.readFileSync("/sys/fs/cgroup/cpu.max", "utf8").trim().split(/\s+/);
        const Quota = Number(QuotaText);
        const Period = Number(PeriodText);
        if (QuotaText !== "max" && Number.isFinite(Quota) && Period > 0) CpuCount = Quota / Period;
    } catch {}
    const MemoryLimit = ReadNumber("/sys/fs/cgroup/memory.max");
    const MemoryCurrent = ReadNumber("/sys/fs/cgroup/memory.current");
    return { cpuCount: CpuCount, memoryLimitBytes: MemoryLimit, memoryCurrentBytes: MemoryCurrent };
}

function ReadDiskAvailable(PathValue) {
    try {
        const Stats = statfsSync(PathValue);
        return Number(Stats.bavail) * Number(Stats.bsize);
    } catch {
        return null;
    }
}

function BuildResourceReport() {
    const Cgroup = ReadCgroupResources();
    const CpuCount = Cgroup.cpuCount || os.cpus().length;
    const MemoryLimit = Cgroup.memoryLimitBytes || os.totalmem();
    const MemoryCurrent = Cgroup.memoryCurrentBytes;
    const MemoryAvailable = MemoryCurrent !== null
        ? Math.max(0, MemoryLimit - MemoryCurrent)
        : os.freemem();
    const DiskAvailable = ReadDiskAvailable("/tmp") ?? ReadDiskAvailable(__dirname) ?? 0;
    const SharedMemoryAvailable = ReadDiskAvailable("/dev/shm");
    const MinimumMemory = 1536 * MIB;
    const MinimumFreeMemory = 512 * MIB;
    const MinimumDisk = 512 * MIB;

    const Checks = {
        cpu: CpuCount >= 2,
        memoryLimit: MemoryLimit >= MinimumMemory,
        freeMemory: MemoryAvailable >= MinimumFreeMemory,
        tempDisk: DiskAvailable >= MinimumDisk
    };

    return {
        sufficient: Object.values(Checks).every(Boolean),
        cpuCount: Number(CpuCount.toFixed(2)),
        memoryLimitMiB: Math.round(MemoryLimit / MIB),
        memoryAvailableMiB: Math.round(MemoryAvailable / MIB),
        tempDiskAvailableMiB: Math.round(DiskAvailable / MIB),
        sharedMemoryAvailableMiB: SharedMemoryAvailable === null
            ? null : Math.round(SharedMemoryAvailable / MIB),
        recommendedMinimums: {
            cpuCount: 2,
            memoryLimitMiB: 1536,
            freeMemoryMiB: 512,
            tempDiskMiB: 512
        },
        checks: Checks
    };
}

function SafeError(ErrorValue) {
    return String(ErrorValue?.message || ErrorValue || "Unknown error")
        .replace(/(password|token|authorization|cookie)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]")
        .slice(0, 600);
}

function SafeUrl(Value) {
    try {
        const Parsed = new URL(String(Value));
        const SafePath = Parsed.pathname.split("/").map(Segment =>
            Segment.length >= 16 && /^[A-Za-z0-9_-]+$/.test(Segment) ? "[redacted]" : Segment
        ).join("/");
        return Parsed.origin + SafePath;
    } catch {
        return String(Value || "").split("?")[0].slice(0, 300);
    }
}

async function WaitForRoute(Page, FileName, TimeoutMs = 20000) {
    const StartedAt = Date.now();
    while (Date.now() - StartedAt < TimeoutMs) {
        const Frame = Page.frames().find(Child => {
            try {
                return new URL(Child.url()).pathname.split("/").pop().toLowerCase() === FileName.toLowerCase();
            } catch {
                return false;
            }
        });
        if (Frame) return Frame;
        await Page.waitForTimeout(250);
    }
    throw new Error("Story shell did not load the " + FileName + " page.");
}

function AttachVisualTrace(Frame) {
    return Frame.evaluate(() => {
        if (window.__storyRewriteChromiumTrace) return true;

        const StableSelectors = [
            "html", "body", "#StoryGlobalGradientBackdrop", "#App",
            "#GameRoot", ".GameLayout", "#Book", "#Illustration",
            "#MultiplayerDock", "#GameChatMessages"
        ];
        const State = {
            startedAt: performance.now(),
            rafFrames: 0,
            mutationRecords: 0,
            addedNodes: 0,
            removedNodes: 0,
            styleMutations: 0,
            classMutations: 0,
            storyBotComposerAdds: 0,
            storyBotComposerRemoves: 0,
            stableRootRemovals: [],
            backgroundChanges: [],
            visibilityChanges: [],
            layoutShiftCount: 0,
            layoutShiftTotal: 0,
            longTaskCount: 0,
            longTaskMaxMs: 0,
            stopped: false
        };
        const IsElement = NodeValue => NodeValue && NodeValue.nodeType === Node.ELEMENT_NODE;
        const ContainsComposer = NodeValue => {
            if (!IsElement(NodeValue)) return false;
            return NodeValue.matches(".StoryBotComposer")
                || Boolean(NodeValue.querySelector(".StoryBotComposer"));
        };
        const ContainsStableRoot = NodeValue => {
            if (!IsElement(NodeValue)) return "";
            for (const Selector of StableSelectors.slice(2)) {
                if (NodeValue.matches(Selector) || NodeValue.querySelector(Selector)) return Selector;
            }
            return "";
        };

        const Observer = new MutationObserver(Records => {
            State.mutationRecords += Records.length;
            for (const Record of Records) {
                if (Record.type === "attributes") {
                    if (Record.attributeName === "style") State.styleMutations += 1;
                    if (Record.attributeName === "class") State.classMutations += 1;
                    continue;
                }
                State.addedNodes += Record.addedNodes.length;
                State.removedNodes += Record.removedNodes.length;
                for (const NodeValue of Record.addedNodes) {
                    if (ContainsComposer(NodeValue)) State.storyBotComposerAdds += 1;
                }
                for (const NodeValue of Record.removedNodes) {
                    if (ContainsComposer(NodeValue)) State.storyBotComposerRemoves += 1;
                    const Stable = ContainsStableRoot(NodeValue);
                    if (Stable && State.stableRootRemovals.length < 40) {
                        State.stableRootRemovals.push({ selector: Stable, atMs: Math.round(performance.now()) });
                    }
                }
            }
        });
        Observer.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["class", "style"],
            childList: true,
            characterData: false,
            subtree: true
        });

        const LastStyles = new Map();
        const LastGeometry = new Map();
        const Sample = () => {
            if (State.stopped) return;
            State.rafFrames += 1;
            for (const Selector of StableSelectors) {
                const Element = Selector === "html"
                    ? document.documentElement
                    : Selector === "body" ? document.body : document.querySelector(Selector);
                if (!Element) continue;
                const Style = getComputedStyle(Element);
                const Rect = Element.getBoundingClientRect();
                const Signature = [
                    Style.backgroundImage,
                    Style.backgroundColor,
                    Style.opacity,
                    Style.visibility,
                    Style.display,
                    Style.filter
                ].join("|");
                const Previous = LastStyles.get(Selector);
                if (Previous && Previous !== Signature) {
                    const IsBackgroundChange = Previous.split("|").slice(0, 2).join("|")
                        !== Signature.split("|").slice(0, 2).join("|");
                    const IsVisibilityChange = Previous.split("|").slice(2, 5).join("|")
                        !== Signature.split("|").slice(2, 5).join("|");
                    if (IsBackgroundChange && State.backgroundChanges.length < 80) {
                        State.backgroundChanges.push({ selector: Selector, atMs: Math.round(performance.now()) });
                    }
                    if (IsVisibilityChange && State.visibilityChanges.length < 80) {
                        State.visibilityChanges.push({ selector: Selector, atMs: Math.round(performance.now()) });
                    }
                }
                LastStyles.set(Selector, Signature);
                const Geometry = [
                    Rect.x, Rect.y, Rect.width, Rect.height
                ].map(Value => Math.round(Value * 10) / 10).join(",");
                LastGeometry.set(Selector, Geometry);
            }
            requestAnimationFrame(Sample);
        };
        requestAnimationFrame(Sample);

        try {
            const LayoutObserver = new PerformanceObserver(List => {
                for (const Entry of List.getEntries()) {
                    if (Entry.hadRecentInput) continue;
                    State.layoutShiftCount += 1;
                    State.layoutShiftTotal += Number(Entry.value || 0);
                }
            });
            LayoutObserver.observe({ type: "layout-shift", buffered: true });
            State.layoutObserver = LayoutObserver;
        } catch {}
        try {
            const LongTaskObserver = new PerformanceObserver(List => {
                for (const Entry of List.getEntries()) {
                    State.longTaskCount += 1;
                    State.longTaskMaxMs = Math.max(State.longTaskMaxMs, Number(Entry.duration || 0));
                }
            });
            LongTaskObserver.observe({ type: "longtask", buffered: true });
            State.longTaskObserver = LongTaskObserver;
        } catch {}

        window.__storyRewriteChromiumTrace = {
            stop() {
                State.stopped = true;
                Observer.disconnect();
                try { State.layoutObserver?.disconnect(); } catch {}
                try { State.longTaskObserver?.disconnect(); } catch {}
                return {
                    durationMs: Math.round(performance.now() - State.startedAt),
                    rafFrames: State.rafFrames,
                    mutationRecords: State.mutationRecords,
                    addedNodes: State.addedNodes,
                    removedNodes: State.removedNodes,
                    styleMutations: State.styleMutations,
                    classMutations: State.classMutations,
                    storyBotComposerAdds: State.storyBotComposerAdds,
                    storyBotComposerRemoves: State.storyBotComposerRemoves,
                    stableRootRemovals: State.stableRootRemovals,
                    backgroundChanges: State.backgroundChanges,
                    visibilityChanges: State.visibilityChanges,
                    layoutShiftCount: State.layoutShiftCount,
                    layoutShiftTotal: Number(State.layoutShiftTotal.toFixed(5)),
                    longTaskCount: State.longTaskCount,
                    longTaskMaxMs: Number(State.longTaskMaxMs.toFixed(2))
                };
            }
        };
        return true;
    });
}

async function EmitScreenshot(Page, Name) {
    try {
        const BufferValue = await Page.screenshot({
            type: "jpeg",
            quality: 28,
            fullPage: false,
            timeout: 12000
        });
        Log("SCREENSHOT", {
            name: Name,
            mime: "image/jpeg",
            bytes: BufferValue.length,
            data: BufferValue.toString("base64")
        });
    } catch (ErrorValue) {
        Log("SCREENSHOT_FAILED", { name: Name, error: SafeError(ErrorValue) });
    }
}

async function EmitFrameScreenshot(Frame, Name) {
    try {
        const FrameElement = await Frame.frameElement();
        const BufferValue = await FrameElement.screenshot({
            type: "jpeg",
            quality: 55,
            timeout: 12000
        });
        Log("SCREENSHOT", {
            name: Name,
            mime: "image/jpeg",
            bytes: BufferValue.length,
            data: BufferValue.toString("base64")
        });
    } catch (ErrorValue) {
        Log("SCREENSHOT_FAILED", { name: Name, error: SafeError(ErrorValue) });
    }
}

async function LoginTestAccount(Page, AuthFrame) {
    if (!TEST_USERNAME || !TEST_PASSWORD) {
        return { status: "skipped_missing_chromium_test_credentials" };
    }

    // The persistent Render Chromium profile can already have a valid login.
    // Reuse the active route rather than clicking controls inside a hidden auth iframe.
    let CurrentRoute = "";
    try {
        CurrentRoute = await Page.evaluate(() => String(window.StoryShell?.GetCurrentRoute?.() || ""));
    } catch {}
    if (CurrentRoute && !/(?:^|\/)auth\.html(?:[?#]|$)/i.test(CurrentRoute)) {
        return {
            status: "logged_in",
            currentRoute: CurrentRoute.slice(0, 80),
            reusedPersistentSession: true
        };
    }

    await AuthFrame.locator("#LoginTab").click();
    await AuthFrame.locator("#UsernameInput").fill(TEST_USERNAME);
    await AuthFrame.locator("#PasswordInput").fill(TEST_PASSWORD);
    await AuthFrame.locator("#AccountSubmit").click();
    await Page.waitForTimeout(6500);

    CurrentRoute = "";
    try {
        CurrentRoute = await Page.evaluate(() => String(window.StoryShell?.GetCurrentRoute?.() || ""));
    } catch {}
    // The shell keeps hidden route iframes alive after navigation. Only its active
    // route determines whether authentication completed; a stale hidden auth frame
    // must not block the gameplay smoke test.
    const AuthStillOpen = !CurrentRoute || /(?:^|\/)auth\.html(?:[?#]|$)/i.test(CurrentRoute);
    const Result = {
        status: !CurrentRoute ? "route_unknown" : AuthStillOpen ? "login_not_completed" : "logged_in",
        currentRoute: CurrentRoute.slice(0, 80)
    };
    if (AuthStillOpen) {
        Result.message = await AuthFrame.locator("#AccountStatus").innerText().catch(() => "");
        Result.message = String(Result.message || "").replace(/\s+/g, " ").slice(0, 200);
    }
    return Result;
}

async function InspectProductionMainGradients(Page) {
    const ActiveRoute = await Page.evaluate(() =>
        String(window.StoryShell?.GetCurrentRoute?.() || "")
    );
    if (!/(?:^|\/)main\.html(?:[?#]|$)/i.test(ActiveRoute)) {
        return { status: "skipped_not_on_main_route", currentRoute: ActiveRoute.slice(0, 80) };
    }

    const MainFrame = await WaitForRoute(Page, "main.html", 15000);
    await MainFrame.waitForFunction(
        () => document.documentElement.dataset.storyGradientTagger === "14",
        null,
        { timeout: 20000 }
    );

    const Result = await MainFrame.evaluate(() => {
        const IsGradient = Value => /(?:repeating-)?(?:linear|radial|conic)-gradient\s*\(/i.test(String(Value || ""));
        const HasOpacity = Value => String(Value || "").split(",").map(Item => Item.trim()).includes("opacity");
        const HasTransform = Value => String(Value || "").split(",").map(Item => Item.trim()).includes("transform");
        const ChildBackdrop = document.getElementById("StoryGlobalGradientBackdrop");
        const HostDocument = window.parent?.document || null;
        const Backdrop = HostDocument?.getElementById("StoryGlobalGradientBackdrop") || null;
        const Hero = document.querySelector(".HomeHero");
        const GlobalCss = [...document.querySelectorAll('link[rel="stylesheet"]')]
            .filter(Link => /(?:^|\/)global-module\.css(?:\?|$)/.test(Link.href));
        const GlobalJs = [...document.querySelectorAll("script[src]")]
            .filter(Script => /(?:^|\/)global-module\.js(?:\?|$)/.test(Script.src));
        const Selectors = [
            { name: "top bar", selector: ".TopBar" },
            { name: "brand mark", selector: ".BrandMark" },
            { name: "top navigation", selector: ".TopActions .UiButton" },
            { name: "hero panel", selector: ".HomeHero" },
            { name: "hero glow", selector: ".HomeHeroGlow" },
            { name: "primary actions", selector: ".HomeActions .PrimaryButton" },
            { name: "secondary actions", selector: ".HomeActions .SecondaryButton" },
            { name: "stat cards", selector: ".StatCard" }
        ];
        const SurfaceGroups = Selectors.map(Group => {
            const Elements = [...document.querySelectorAll(Group.selector)];
            const Items = Elements.map(Element => {
                const Style = getComputedStyle(Element);
                const Before = getComputedStyle(Element, "::before");
                const After = getComputedStyle(Element, "::after");
                const Layers = [];
                if (IsGradient(Style.backgroundImage)) {
                    Layers.push({
                        kind: "background",
                        managed: Element.dataset.storyGradientCompositor === "global-module",
                        willChange: Style.willChange
                    });
                }
                if (IsGradient(Before.backgroundImage)) {
                    Layers.push({
                        kind: "before",
                        managed: Element.dataset.storyGradientBefore === "native",
                        willChange: Before.willChange
                    });
                }
                if (IsGradient(After.backgroundImage)) {
                    Layers.push({
                        kind: "after",
                        managed: Element.dataset.storyGradientAfter === "native",
                        willChange: After.willChange
                    });
                }
                return {
                    managed: Element.dataset.storyGradientManaged === "global-module",
                    token: Element.getAttribute("data-story-gradient") || "",
                    layers: Layers,
                    willChange: Style.willChange
                };
            });
            return {
                name: Group.name,
                count: Elements.length,
                passed: Elements.length > 0 && Items.every(Item =>
                    Item.managed
                    && Item.layers.length > 0
                    && Item.layers.every(Layer =>
                        Layer.managed && HasOpacity(Layer.willChange) && !HasTransform(Layer.willChange))
                )
            };
        });
        const HeroStyle = Hero ? getComputedStyle(Hero) : null;
        const HeroAfter = Hero ? getComputedStyle(Hero, "::after") : null;
        const BackdropStyle = Backdrop && HostDocument ? HostDocument.defaultView.getComputedStyle(Backdrop) : null;
        const ActiveBackdropLayer = Backdrop?.querySelector('.StoryGlobalGradientLayer[data-story-gradient-backdrop-active="true"]') || null;
        const ActiveBackdropStyle = ActiveBackdropLayer && HostDocument
            ? HostDocument.defaultView.getComputedStyle(ActiveBackdropLayer) : null;
        const ChildBackdropStyle = ChildBackdrop ? getComputedStyle(ChildBackdrop) : null;
        const Badge = document.querySelector(".StoryBuildVersion");
        return {
            theme: document.body.dataset.storyGradientTheme || "",
            module: {
                version: window.GlobalModule?.version || "",
                tagger: document.documentElement.dataset.storyGradientTagger || "",
                cssImports: GlobalCss.length,
                jsImports: GlobalJs.length,
                discovered: window.GlobalModule?.gradients?.discoveredElements?.() ?? -1,
                composited: window.GlobalModule?.gradients?.compositedElements?.() ?? -1,
                rasterized: window.GlobalModule?.gradients?.rasterizedElements?.() ?? -1,
                metadata: document.querySelector('meta[name="story-rewrite-global-module"]')?.content || ""
            },
            buildBadge: Badge?.textContent?.trim() || "",
            shell: {
                theme: HostDocument?.body?.dataset?.storyGradientTheme || "",
                moduleVersion: window.parent?.GlobalModule?.version || "",
                frameHosted: document.documentElement.dataset.storyShellHosted === "1"
            },
            backdrop: Backdrop && BackdropStyle ? {
                position: BackdropStyle.position,
                backgroundImage: ActiveBackdropStyle?.backgroundImage || "",
                activeTheme: ActiveBackdropLayer?.dataset.storyGradientBackdropTheme || "",
                activeLayerCount: Backdrop.querySelectorAll('.StoryGlobalGradientLayer[data-story-gradient-backdrop-active="true"]').length,
                layerCount: Backdrop.querySelectorAll(":scope > .StoryGlobalGradientLayer").length,
                activeLayerOpacity: ActiveBackdropStyle?.opacity || "",
                activeLayerWillChange: ActiveBackdropStyle?.willChange || "",
                willChange: BackdropStyle.willChange,
                transform: BackdropStyle.transform
            } : null,
            childBackdrop: ChildBackdrop && ChildBackdropStyle ? {
                display: ChildBackdropStyle.display,
                backgroundImage: ChildBackdropStyle.backgroundImage
            } : null,
            hero: Hero && HeroStyle && HeroAfter ? {
                marker: Hero.dataset.storyGradientCompositorLayer || "",
                managed: Hero.dataset.storyGradientManaged === "global-module",
                backgroundImage: HeroStyle.backgroundImage,
                willChange: HeroStyle.willChange,
                afterImage: HeroAfter.backgroundImage,
                afterTag: Hero.dataset.storyGradientAfter || "",
                afterWillChange: HeroAfter.willChange
            } : null,
            surfaceGroups: SurfaceGroups
        };
    });

    const Failures = [];
    if (Result.theme !== "home") Failures.push("main route did not select the home gradient theme");
    if (Result.module.version !== "2.5.0" || Result.module.tagger !== "14"
        || Result.module.cssImports !== 1 || Result.module.jsImports !== 1
        || Result.module.metadata !== "2.5.0" || Result.module.discovered < 1
        || Result.module.composited < 1 || Result.module.rasterized !== 0) {
        Failures.push("GlobalModule did not initialize exactly once with the expected compositor registry");
    }
    if (Result.buildBadge && !Result.buildBadge.includes("v3.57")) {
        Failures.push("visible frontend build badge is stale: " + Result.buildBadge);
    }
    if (!Result.shell || !Result.shell.frameHosted || Result.shell.theme !== Result.theme
        || Result.shell.moduleVersion !== "2.5.0") {
        Failures.push("the active route did not hand off its theme to the shell GlobalModule");
    }
    if (!Result.childBackdrop || Result.childBackdrop.display !== "none") {
        Failures.push("the active iframe is still painting a duplicate viewport backdrop");
    }
    if (!Result.backdrop || Result.backdrop.position !== "fixed"
        || !IsGradientString(Result.backdrop.backgroundImage)
        || Result.backdrop.activeTheme !== "home"
        || Result.backdrop.activeLayerCount !== 1
        || Result.backdrop.layerCount < 10
        || Result.backdrop.activeLayerOpacity !== "1"
        || !HasOpacityOrTransform(Result.backdrop.activeLayerWillChange, "opacity")
        || !HasOpacityOrTransform(Result.backdrop.willChange, "transform")
        || Result.backdrop.transform === "none") {
        Failures.push("the shell backdrop did not retain one active, prewarmed registered theme layer");
    }
    if (!Result.hero || Result.hero.marker !== "after" || !Result.hero.managed
        || Result.hero.backgroundImage !== "none"
        || !IsGradientString(Result.hero.afterImage)
        || Result.hero.afterTag !== "native"
        || !HasOpacityOrTransform(Result.hero.afterWillChange, "opacity")
        || HasOpacityOrTransform(Result.hero.willChange, "opacity")
        || HasOpacityOrTransform(Result.hero.willChange, "transform")) {
        Failures.push("the large hero is not isolated on its own cached ::after gradient surface");
    }
    const FailedGroups = Result.surfaceGroups.filter(Group => !Group.passed);
    if (FailedGroups.length) Failures.push("uncached main-page surfaces: " + FailedGroups.map(Group => Group.name).join(", "));

    const Dynamic = await MainFrame.evaluate(async () => {
        const WaitForPaint = () => new Promise(resolve =>
            requestAnimationFrame(() => requestAnimationFrame(resolve))
        );
        const Inline = document.createElement("div");
        Inline.id = "StoryMainGradientProbe";
        Inline.style.backgroundImage = "linear-gradient(45deg, #123456, #654321)";
        document.body.appendChild(Inline);
        await WaitForPaint();
        const Initial = {
            managed: Inline.dataset.storyGradientManaged === "global-module",
            compositor: Inline.dataset.storyGradientCompositor === "global-module",
            willChange: getComputedStyle(Inline).willChange
        };
        Inline.style.backgroundImage = "radial-gradient(circle, #123456, #654321)";
        await WaitForPaint();
        const Updated = {
            managed: Inline.dataset.storyGradientManaged === "global-module",
            compositor: Inline.dataset.storyGradientCompositor === "global-module",
            willChange: getComputedStyle(Inline).willChange,
            backgroundImage: getComputedStyle(Inline).backgroundImage
        };

        const Style = document.createElement("style");
        Style.textContent = "#StoryMainPseudoGradientProbe::before{content:'';display:block;width:24px;height:24px;background-image:linear-gradient(45deg,#123456,#654321)}";
        const Pseudo = document.createElement("div");
        Pseudo.id = "StoryMainPseudoGradientProbe";
        document.head.appendChild(Style);
        document.body.appendChild(Pseudo);
        await WaitForPaint();
        const PseudoState = {
            managed: Pseudo.dataset.storyGradientManaged === "global-module",
            beforeTag: Pseudo.dataset.storyGradientBefore === "native",
            willChange: getComputedStyle(Pseudo, "::before").willChange,
            backgroundImage: getComputedStyle(Pseudo, "::before").backgroundImage
        };
        Inline.remove();
        Pseudo.remove();
        Style.remove();
        return { initial: Initial, updated: Updated, pseudo: PseudoState };
    });
    const MutationFiltering = await MainFrame.evaluate(async () => {
        const WaitForPaint = () => new Promise(resolve =>
            requestAnimationFrame(() => requestAnimationFrame(resolve))
        );
        const Probe = document.createElement("div");
        Probe.id = "StoryMainStyleMutationProbe";
        Probe.style.backgroundImage = "linear-gradient(45deg, #123456, #654321)";
        document.body.appendChild(Probe);
        await WaitForPaint();

        const ReadTagPasses = () => Number(window.GlobalModule?.gradients?.tagPasses?.() ?? -1);
        const BeforeLayoutChange = ReadTagPasses();
        Probe.style.width = "128px";
        await WaitForPaint();
        const AfterLayoutChange = ReadTagPasses();

        Probe.style.backgroundImage = "radial-gradient(circle, #123456, #654321)";
        await WaitForPaint();
        const AfterGradientChange = ReadTagPasses();
        const Result = {
            layoutOnlyTagPasses: AfterLayoutChange - BeforeLayoutChange,
            gradientChangeTagPasses: AfterGradientChange - AfterLayoutChange,
            managedAfterGradientChange: Probe.dataset.storyGradientManaged === "global-module",
            backgroundImage: getComputedStyle(Probe).backgroundImage
        };
        Probe.remove();
        return Result;
    });
    const MutationFilteringPassed = MutationFiltering.layoutOnlyTagPasses === 0
        && MutationFiltering.gradientChangeTagPasses >= 1
        && MutationFiltering.managedAfterGradientChange
        && IsGradientString(MutationFiltering.backgroundImage);
    if (!MutationFilteringPassed) {
        Failures.push("GlobalModule re-scanned layout-only inline style changes or missed a real gradient change");
    }

    const DynamicPassed = Dynamic.initial.managed && Dynamic.initial.compositor
        && HasOpacityOrTransform(Dynamic.initial.willChange, "opacity")
        && Dynamic.updated.managed && Dynamic.updated.compositor
        && HasOpacityOrTransform(Dynamic.updated.willChange, "opacity")
        && IsGradientString(Dynamic.updated.backgroundImage)
        && Dynamic.pseudo.managed && Dynamic.pseudo.beforeTag
        && HasOpacityOrTransform(Dynamic.pseudo.willChange, "opacity")
        && IsGradientString(Dynamic.pseudo.backgroundImage);
    if (!DynamicPassed) Failures.push("GlobalModule missed a dynamically inserted or updated native gradient");

    if (Failures.length) {
        throw new Error("Production main-page gradient verification failed: "
            + JSON.stringify({ failures: Failures, result: Result, dynamic: Dynamic }));
    }

    await EmitFrameScreenshot(MainFrame, "production-main-gradient-layout");
    return {
        status: "passed",
        globalModule: Result.module,
        buildBadge: Result.buildBadge,
        backdrop: Result.backdrop,
        hero: Result.hero,
        surfaceGroups: Result.surfaceGroups,
        dynamicGradientCoverage: Dynamic,
        styleMutationFiltering: MutationFiltering
    };
}


async function InspectShellGradientHandoff(Page) {
    async function InspectRoute(Route) {
        const Transition = await Page.evaluate(Value => {
            const Backdrop = document.getElementById("StoryGlobalGradientBackdrop");
            const PreviousTheme = Backdrop?.dataset.storyGradientActiveTheme || "";
            const PreviousLayer = PreviousTheme
                ? Backdrop.querySelector('.StoryGlobalGradientLayer[data-story-gradient-backdrop-theme="' + PreviousTheme + '"]')
                : null;
            const PreviousOpacityBeforeNavigate = PreviousLayer
                ? getComputedStyle(PreviousLayer).opacity : "";
            const Frame = [...document.querySelectorAll("iframe.StoryShellFrame")]
                .find(Item => String(Item.dataset.storyRoute || "").split(/[?#]/)[0] === Value);
            const TargetWasLoaded = Frame?.dataset.storyLoaded === "1";
            const TargetTheme = Frame?.contentWindow?.GlobalModule?.gradients?.detectTheme?.() || "";
            const Accepted = Boolean(window.StoryShell?.Navigate?.(Value));
            const PreviousOpacityAfterNavigate = PreviousLayer
                ? getComputedStyle(PreviousLayer).opacity : "";
            return {
                accepted: Accepted,
                previousTheme: PreviousTheme,
                targetTheme: TargetTheme,
                targetWasLoaded: TargetWasLoaded,
                previousOpacityBeforeNavigate: PreviousOpacityBeforeNavigate,
                previousOpacityAfterNavigate: PreviousOpacityAfterNavigate,
                activeThemeAfterNavigate: Backdrop?.dataset.storyGradientActiveTheme || ""
            };
        }, Route);
        if (!Transition.accepted) throw new Error("The persistent shell rejected route " + Route + ".");
        const RequiresPrewarmCheck = Transition.targetWasLoaded
            && Transition.previousTheme
            && Transition.targetTheme
            && Transition.previousTheme !== Transition.targetTheme;
        const PreservedPreviousCanvas = !RequiresPrewarmCheck
            || (Transition.previousOpacityBeforeNavigate === "1"
                && Transition.previousOpacityAfterNavigate === "1"
                && Transition.activeThemeAfterNavigate === Transition.previousTheme);
        if (!PreservedPreviousCanvas) {
            throw new Error("The previous gradient canvas was hidden during destination prewarming on "
                + Route + ": " + JSON.stringify(Transition));
        }

        await Page.waitForFunction(
            Value => window.StoryShell?.GetCurrentRoute?.() === Value,
            Route,
            { timeout: 25000 }
        );
        const Frame = await WaitForRoute(Page, Route, 25000);
        await Frame.waitForFunction(
            () => document.documentElement?.dataset.storyShellHosted === "1"
                && Boolean(document.getElementById("StoryGlobalGradientBackdrop")),
            null,
            { timeout: 12000 }
        );
        await Page.waitForTimeout(100);

        await Page.waitForFunction(Value => {
            const FrameElement = [...document.querySelectorAll("iframe.StoryShellFrame")]
                .find(Item => String(Item.dataset.storyRoute || "").split(/[?#]/)[0] === Value);
            if (!FrameElement || FrameElement.style.opacity !== "1"
                || getComputedStyle(FrameElement).visibility !== "visible") return false;
            const Theme = FrameElement.contentWindow?.GlobalModule?.gradients?.detectTheme?.() || "";
            const ActiveLayer = document.getElementById("StoryGlobalGradientBackdrop")
                ?.querySelector('.StoryGlobalGradientLayer[data-story-gradient-backdrop-active="true"]');
            return ActiveLayer?.dataset.storyGradientBackdropTheme === Theme;
        }, Route, { timeout: 15000 });

        const Host = await Page.evaluate(Value => {
            const Backdrop = document.getElementById("StoryGlobalGradientBackdrop");
            const FrameElement = [...document.querySelectorAll("iframe.StoryShellFrame")]
                .find(Item => String(Item.dataset.storyRoute || "").split(/[?#]/)[0] === Value);
            if (!Backdrop || !FrameElement) return null;
            const BackdropStyle = getComputedStyle(Backdrop);
            const FrameStyle = getComputedStyle(FrameElement);
            const ActiveLayer = Backdrop.querySelector('.StoryGlobalGradientLayer[data-story-gradient-backdrop-active="true"]');
            const ActiveLayerStyle = ActiveLayer ? getComputedStyle(ActiveLayer) : null;
            return {
                theme: document.body.dataset.storyGradientTheme || "",
                backdropDisplay: BackdropStyle.display,
                backdropPosition: BackdropStyle.position,
                backdropImage: ActiveLayerStyle?.backgroundImage || "",
                activeLayerColor: ActiveLayerStyle?.backgroundColor || "",
                activeTheme: ActiveLayer?.dataset.storyGradientBackdropTheme || "",
                activeLayerCount: Backdrop.querySelectorAll('.StoryGlobalGradientLayer[data-story-gradient-backdrop-active="true"]').length,
                layerCount: Backdrop.querySelectorAll(":scope > .StoryGlobalGradientLayer").length,
                frameBackgroundColor: FrameStyle.backgroundColor,
                frameBackgroundImage: FrameStyle.backgroundImage,
                frameOpacity: FrameStyle.opacity,
                frameVisibility: FrameStyle.visibility,
                framePointerEvents: FrameStyle.pointerEvents
            };
        }, Route);
        const Child = await Frame.evaluate(() => {
            const Backdrop = document.getElementById("StoryGlobalGradientBackdrop");
            const BackdropStyle = Backdrop ? getComputedStyle(Backdrop) : null;
            const Hero = document.querySelector(".HomeHero");
            const HeroAfter = Hero ? getComputedStyle(Hero, "::after") : null;
            return {
                hosted: document.documentElement.dataset.storyShellHosted === "1",
                moduleVersion: window.GlobalModule?.version || "",
                theme: document.body.dataset.storyGradientTheme || window.GlobalModule?.gradients?.detectTheme?.() || "",
                backdropDisplay: BackdropStyle?.display || "missing",
                backdropImage: BackdropStyle?.backgroundImage || "",
                heroAfterImage: HeroAfter?.backgroundImage || ""
            };
        });

        // account-settings intentionally uses the registered solid brown
        // canvas (no CSS gradient). Every other shell theme must retain its
        // native gradient image during the iframe handoff.
        const BackdropAppearanceValid = Child.theme === "account-settings"
            ? Host?.backdropImage === "none" && Host?.activeLayerColor === "rgb(141, 104, 73)"
            : IsGradientString(Host?.backdropImage);
        if (!Host || Host.theme !== Child.theme
            || Host.backdropDisplay !== "block"
            || Host.backdropPosition !== "fixed"
            || !BackdropAppearanceValid
            || Host.activeTheme !== Child.theme
            || Host.activeLayerCount !== 1
            || Host.layerCount < 10
            || Host.frameOpacity !== "1"
            || Host.frameVisibility !== "visible"
            || Host.framePointerEvents !== "auto"
            || Host.frameBackgroundColor !== "rgba(0, 0, 0, 0)"
            || Host.frameBackgroundImage !== "none"
            || !Child.hosted
            || Child.moduleVersion !== "2.5.0"
            || Child.backdropDisplay !== "none") {
            throw new Error("Shell/iframe gradient ownership was not unified on " + Route + ": "
                + JSON.stringify({ host: Host, child: Child }));
        }
        if (Route === "main.html" && !IsGradientString(Child.heroAfterImage)) {
            throw new Error("The home hero's authored gradient did not survive shell canvas handoff.");
        }
        return {
            route: Route,
            host: Host,
            child: Child,
            transition: Transition,
            previousCanvasPreservedDuringPrewarm: PreservedPreviousCanvas
        };
    }

    const RouteSequence = [
        "levels.html", "main.html",
        "settings.html", "main.html",
        "social.html", "main.html",
        "multiplayer.html", "main.html",
        "levels.html", "main.html"
    ];
    const RouteChecks = [];
    for (const Route of RouteSequence) RouteChecks.push(await InspectRoute(Route));
    const Home = RouteChecks[RouteChecks.length - 1];
    const HomeFrame = await WaitForRoute(Page, "main.html", 10000);
    await EmitFrameScreenshot(HomeFrame, "production-main-gradient-shell-return");
    return {
        status: "passed",
        singleBackdropAcrossRoutes: true,
        repeatedRouteSwitches: RouteChecks.map(Item => ({
            route: Item.route,
            activeTheme: Item.host.activeTheme,
            activeLayerCount: Item.host.activeLayerCount,
            layerCount: Item.host.layerCount,
            frameOpacity: Item.host.frameOpacity,
            previousCanvasPreservedDuringPrewarm: Item.previousCanvasPreservedDuringPrewarm
        })),
        transitionPrewarmChecks: RouteChecks.map(Item => Item.transition),
        homeAfterReturn: Home
    };
}

function IsGradientString(Value) {
    return /(?:repeating-)?(?:linear|radial|conic)-gradient\s*\(/i.test(String(Value || ""));
}

function HasOpacityOrTransform(Value, Property) {
    return String(Value || "").split(",").map(Item => Item.trim()).includes(Property);
}

async function RunGameInteractionTest(Page) {
    if (!TEST_USERNAME || !TEST_PASSWORD) {
        return { status: "blocked_missing_test_account_credentials" };
    }

    const Navigated = await Page.evaluate(() =>
        Boolean(window.StoryShell?.Navigate?.("multiplayer.html"))
    );
    if (!Navigated) return { status: "failed_shell_navigation_to_multiplayer" };

    const LobbyFrame = await WaitForRoute(Page, "multiplayer.html", 25000);
    await LobbyFrame.locator("#CreateRoomButton").waitFor({ state: "visible", timeout: 18000 });

    let RoomCreated = false;
    let Outcome = null;
    let Cleanup = "not_required";

    try {
        await AttachVisualTrace(LobbyFrame);
        await EmitFrameScreenshot(LobbyFrame, "multiplayer-before-temporary-room");

        // Use the real game's Create Game action. It creates a fresh code and
        // joins the room with the authenticated test account.
        await LobbyFrame.locator("#CreateRoomButton").click();

        const Deadline = Date.now() + 60000;
        let State = null;
        while (Date.now() < Deadline) {
            State = await LobbyFrame.evaluate(() => {
                const ActiveRoom = document.getElementById("ActiveRoom");
                const SecurityOverlay = document.getElementById("RoomTurnstileContainer");
                const SessionConflict = document.getElementById("MultiplayerSessionConflict");
                return {
                    roomReady: Boolean(ActiveRoom && !ActiveRoom.classList.contains("Hidden")),
                    turnstileVisible: Boolean(SecurityOverlay && !SecurityOverlay.classList.contains("Hidden")),
                    sessionConflictVisible: Boolean(SessionConflict && !SessionConflict.classList.contains("Hidden")),
                    lobbyStatus: String(document.getElementById("LobbyStatus")?.textContent || "")
                        .replace(/\s+/g, " ").trim().slice(0, 180)
                };
            });

            if (State.roomReady) {
                RoomCreated = true;
                break;
            }
            if (State.turnstileVisible) {
                Outcome = {
                    status: "blocked_turnstile_requires_real_browser_verification",
                    explanation: "The game's own multiplayer verification is required. No trust pass is injected or bypassed.",
                    turnstileVisible: true,
                    lobbyStatus: State.lobbyStatus
                };
                break;
            }
            if (State.sessionConflictVisible) {
                Outcome = {
                    status: "blocked_test_account_has_another_active_session",
                    lobbyStatus: State.lobbyStatus
                };
                break;
            }
            await Page.waitForTimeout(250);
        }

        if (!Outcome && !RoomCreated) {
            Outcome = {
                status: "temporary_room_creation_timeout",
                lobbyStatus: State?.lobbyStatus || ""
            };
        }

        if (RoomCreated) {
            const LobbyInitial = await LobbyFrame.evaluate(() => ({
                activeRoomVisible: !document.getElementById("ActiveRoom")?.classList.contains("Hidden"),
                playerCount: String(document.getElementById("PlayerCount")?.textContent || ""),
                chatInputPresent: Boolean(document.getElementById("ChatInput")),
                chatTogglePresent: Boolean(document.getElementById("ToggleLobbyChatButton"))
            }));

            const ChatToggle = LobbyFrame.locator("#ToggleLobbyChatButton");
            const ChatInput = LobbyFrame.locator("#ChatInput");
            if (await ChatToggle.count().catch(() => 0)) {
                await ChatToggle.click();
                if (await ChatInput.count().catch(() => 0)) {
                    await ChatInput.fill("Chromium lobby typing check");
                    await ChatInput.fill("");
                }
                await ChatToggle.click();
            }

            await Page.waitForTimeout(600);
            const LobbyTrace = await LobbyFrame.evaluate(() =>
                window.__storyRewriteChromiumTrace?.stop?.() || null
            );
            await EmitFrameScreenshot(LobbyFrame, "multiplayer-temporary-room-created");

            Outcome = {
                status: "temporary_room_lobby_test_completed",
                explanation: "The browser created a real temporary room and tested lobby chat visibility and typing. A full gameplay match needs a second player; the runner does not fake one or bypass the game's start rule.",
                lobbyInitial: LobbyInitial,
                lobbyVisualTrace: LobbyTrace
            };
        }
    } catch (ErrorValue) {
        Outcome = {
            status: "chromium_multiplayer_test_error",
            error: SafeError(ErrorValue),
            temporaryRoomCreated: RoomCreated
        };
    } finally {
        if (RoomCreated) {
            try {
                // The actual host Leave Room control removes the test player.
                // The backend's existing empty-room cleanup timer then expires
                // the unused temporary room automatically.
                await LobbyFrame.evaluate(() => {
                    const ActiveRoom = document.getElementById("ActiveRoom");
                    if (!ActiveRoom || ActiveRoom.classList.contains("Hidden")) return false;
                    const LeaveButton = document.getElementById("LeaveButton");
                    if (!LeaveButton) return false;
                    LeaveButton.click();
                    return true;
                });
                const CleanupDeadline = Date.now() + 12000;
                while (Date.now() < CleanupDeadline) {
                    const IsGone = await LobbyFrame.evaluate(() => {
                        const ActiveRoom = document.getElementById("ActiveRoom");
                        return !ActiveRoom || ActiveRoom.classList.contains("Hidden");
                    }).catch(() => false);
                    if (IsGone) {
                        Cleanup = "host_left_empty_room_cleanup_scheduled";
                        break;
                    }
                    await Page.waitForTimeout(250);
                }
                if (Cleanup === "not_required") Cleanup = "leave_requested_cleanup_not_confirmed";
            } catch (ErrorValue) {
                Cleanup = "cleanup_error: " + SafeError(ErrorValue);
            }
        }
    }

    if (Outcome) {
        Outcome.temporaryRoomCreated = RoomCreated;
        Outcome.temporaryRoomCleanup = Cleanup;
        return Outcome;
    }
    return {
        status: "chromium_test_finished_without_result",
        temporaryRoomCreated: RoomCreated,
        temporaryRoomCleanup: Cleanup
    };
}

async function Run() {
    const StartedAt = Date.now();
    const Report = {
        startedAt: new Date().toISOString(),
        target: BASE_URL,
        browser: "self-hosted Chromium via @sparticuz/chromium + Playwright",
        status: "starting"
    };

    let Browser = null;
    let Context = null;
    let Page = null;
    const Timer = setTimeout(() => {
        console.error(PREFIX + " hard timeout reached; exiting.");
        process.exit(2);
    }, RUN_TIMEOUT_MS);
    Timer.unref?.();

    try {
        const Lock = AcquireChromiumRunLock();
        if (!Lock.ok) {
            Report.status = "chromium_test_already_running";
            Report.error = Lock.reason;
            Report.lock = { startedAt: Lock.startedAt || null };
            return Report;
        }

        const Resources = BuildResourceReport();
        Report.resources = Resources;
        Log("RESOURCE_PREFLIGHT", Resources);
        if (!Resources.sufficient) {
            Report.status = "insufficient_server_resources";
            return Report;
        }

        const ExecutablePath = await ChromiumBinary.executablePath();
        Context = await PlaywrightChromium.launchPersistentContext(CHROMIUM_PROFILE_DIR, {
            headless: true,
            executablePath: ExecutablePath,
            args: ChromiumBinary.args,
            timeout: 30000,
            viewport: { width: 1280, height: 820 },
            deviceScaleFactor: 1,
            colorScheme: "dark"
        });
        Browser = Context.browser();
        Report.chromiumVersion = Browser?.version?.() || null;
        Log("BROWSER_LAUNCHED", {
            chromiumVersion: Report.chromiumVersion,
            executableReady: Boolean(ExecutablePath),
            processIsolation: "separate child process",
            profilePersistence: "Chromium user-data directory; multiplayer verification is kept in browser storage, not an environment variable"
        });

        Page = Context.pages()[0] || await Context.newPage();
        Page.setDefaultTimeout(12000);

        const ConsoleErrors = [];
        const PageErrors = [];
        const FailedRequests = [];
        const ServerErrors = [];
        Page.on("console", Message => {
            if (Message.type() === "error" && ConsoleErrors.length < 80) {
                ConsoleErrors.push(String(Message.text()).slice(0, 300));
            }
        });
        Page.on("pageerror", ErrorValue => {
            if (PageErrors.length < 80) PageErrors.push(SafeError(ErrorValue));
        });
        Page.on("requestfailed", Request => {
            if (FailedRequests.length < 80) {
                FailedRequests.push({
                    url: SafeUrl(Request.url()),
                    error: String(Request.failure()?.errorText || "").slice(0, 120)
                });
            }
        });
        Page.on("response", Response => {
            if (Response.status() >= 500 && ServerErrors.length < 80) {
                ServerErrors.push({
                    status: Response.status(),
                    url: SafeUrl(Response.url())
                });
            }
        });

        const AuthUrl = BASE_URL + "/index.html#auth.html";
        const AuthResponse = await Page.goto(AuthUrl, {
            waitUntil: "domcontentloaded",
            timeout: 45000
        });
        const AuthFrame = await WaitForRoute(Page, "auth.html", 25000);
        await AuthFrame.locator("#AccountForm").waitFor({ state: "visible", timeout: 15000 });
        await Page.waitForTimeout(1200);
        Report.publicPage = {
            requested: AuthUrl,
            responseStatus: AuthResponse?.status() ?? null,
            finalUrl: Page.url(),
            shellRoute: await Page.evaluate(() => String(window.StoryShell?.GetCurrentRoute?.() || "")),
            title: await Page.title()
        };
        await EmitScreenshot(Page, "production-auth-page");

        const Login = await LoginTestAccount(Page, AuthFrame);
        Report.testAccount = Login;
        if (Login.status === "logged_in") {
            try {
                Report.mainPageGradients = await InspectProductionMainGradients(Page);
            } catch (GradientError) {
                Report.mainPageGradients = {
                    status: "failed",
                    error: SafeError(GradientError)
                };
            }
            if (Report.mainPageGradients?.status === "passed") {
                try {
                    Report.shellGradientHandoff = await InspectShellGradientHandoff(Page);
                } catch (GradientError) {
                    Report.shellGradientHandoff = {
                        status: "failed",
                        error: SafeError(GradientError)
                    };
                }
            }
            Report.gameplay = await RunGameInteractionTest(Page);
        } else {
            Report.gameplay = {
                status: "blocked_until_test_account_login",
                requiredEnvironment: [
                    "CHROMIUM_TEST_USERNAME",
                    "CHROMIUM_TEST_PASSWORD"
                ],
                roomCodeEnvironment: "not_required; the runner creates and destroys its own temporary room",
                trustPassEnvironment: "not_required; the live site's verification is handled in the persistent Chromium browser profile"
            };
        }

        Report.browserErrors = {
            console: ConsoleErrors,
            page: PageErrors,
            failedRequests: FailedRequests,
            server5xx: ServerErrors
        };
        const CompletedStatuses = new Set([
            "browser_actions_completed",
            "temporary_room_lobby_test_completed"
        ]);
        const GradientPassed = Report.mainPageGradients?.status === "passed"
            && Report.shellGradientHandoff?.status === "passed";
        if (Report.mainPageGradients?.status === "failed"
            || Report.shellGradientHandoff?.status === "failed") {
            Report.status = "chromium_gradient_test_failed";
        } else if (CompletedStatuses.has(Report.gameplay?.status)) {
            Report.status = "chromium_multiplayer_test_completed";
        } else if (GradientPassed
            && Report.gameplay?.status === "blocked_turnstile_requires_real_browser_verification") {
            Report.status = "chromium_gradient_test_completed_gameplay_blocked";
        } else {
            Report.status = "browser_started_multiplayer_test_not_completed";
        }
        return Report;
    } catch (ErrorValue) {
        Report.status = "browser_test_error";
        Report.error = SafeError(ErrorValue);
        return Report;
    } finally {
        ReleaseChromiumRunLock();
        if (Context) await Context.close().catch(() => {});
        else if (Browser) await Browser.close().catch(() => {});
        Report.durationMs = Date.now() - StartedAt;
        Report.finishedAt = new Date().toISOString();
        Log("RESULT", Report);
        clearTimeout(Timer);
    }
}

Run().then(Report => {
    const SuccessfulStatuses = new Set([
        "chromium_multiplayer_test_completed",
        "chromium_gradient_test_completed_gameplay_blocked"
    ]);
    if (!SuccessfulStatuses.has(Report.status)) process.exitCode = 1;
}).catch(ErrorValue => {
    Log("FATAL", { error: SafeError(ErrorValue) });
    process.exitCode = 1;
});
