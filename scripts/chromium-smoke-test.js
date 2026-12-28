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
            ".TopBar", ".BrandMark", ".HomeHero", ".HomeHeroGlow", ".StatCard",
            ".GameSelectHeader", ".WorldStripPanel", ".ChapterGameHeader",
            ".StageMapArea", ".StageBriefing", ".WorldTab", ".StageNode", "#GameRoot", ".GameLayout",
            "#Book", "#Illustration", ".GameScene",
            "#CompleteOverlay .OverlayCard", "#GameOverOverlay .OverlayCard",
            "#ChapterOverlay .OverlayCard", "#TravelOverlay .OverlayCard",
            "#TbcOverlay .OverlayCard", "#MultiplayerDock", "#GameChatMessages"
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
                const BeforeImage = Selector === ".GameScene"
                    ? getComputedStyle(Element, "::before").backgroundImage : "";
                const AfterImage = Selector === ".GameScene"
                    ? getComputedStyle(Element, "::after").backgroundImage : "";
                const Signature = [
                    Style.backgroundImage,
                    Style.backgroundColor,
                    BeforeImage,
                    AfterImage,
                    Style.opacity,
                    Style.visibility,
                    Style.display,
                    Style.filter
                ].join("|");
                const Previous = LastStyles.get(Selector);
                if (Previous && Previous !== Signature) {
                    const IsBackgroundChange = Previous.split("|").slice(0, 4).join("|")
                        !== Signature.split("|").slice(0, 4).join("|");
                    const IsVisibilityChange = Previous.split("|").slice(4, 7).join("|")
                        !== Signature.split("|").slice(4, 7).join("|");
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
                const GradientElements = Array.from(document.querySelectorAll("*"));
                const GradientInventory = {
                    nativeElementGradients: GradientElements.filter(Element =>
                        /(?:repeating-)?(?:linear|radial|conic)-gradient\s*\(/i.test(getComputedStyle(Element).backgroundImage)
                    ).length,
                    decodedElementSnapshots: document.querySelectorAll('[data-story-gradient-cache="ready"]').length,
                sharedBackdropCached: Boolean(document.querySelector('body > .StoryGlobalGradientBackdrop[data-story-gradient-cache="ready"]')),
                    sharedBackdropCached: Boolean(document.querySelector('body > .StoryGlobalGradientBackdrop[data-story-gradient-cache="ready"]')),
                    cachedBeforePseudoLayers: document.querySelectorAll('[data-story-gradient-before-cache="global-module"]').length,
                    cachedAfterPseudoLayers: document.querySelectorAll('[data-story-gradient-after-cache="global-module"]').length,
                    nativeScenePseudoGradients: GradientElements.reduce((Count, Element) => {
                        const Before = getComputedStyle(Element, "::before").backgroundImage;
                        const After = getComputedStyle(Element, "::after").backgroundImage;
                        return Count
                            + Number(/(?:repeating-)?(?:linear|radial|conic)-gradient\s*\(/i.test(Before))
                            + Number(/(?:repeating-)?(?:linear|radial|conic)-gradient\s*\(/i.test(After));
                    }, 0),
                    moduleVersion: window.GlobalModule?.version || "",
                    moduleTagger: document.documentElement.dataset.storyGradientTagger || ""
                };
                return {
                    durationMs: Math.round(performance.now() - State.startedAt),
                    gradientInventory: GradientInventory,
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

async function LoginTestAccount(Page, AuthFrame) {
    let CurrentRoute = "";
    try {
        CurrentRoute = await Page.evaluate(() => String(window.StoryShell?.GetCurrentRoute?.() || ""));
    } catch {}

    // The shell preloads auth.html in a hidden iframe. If it has already
    // redirected the active route to main.html, the persistent Chromium
    // profile is authenticated; never click controls in the hidden auth frame.
    if (CurrentRoute && !["auth.html", "account.html"].includes(CurrentRoute.split("?")[0])) {
        return { status: "already_authenticated", currentRoute: CurrentRoute.slice(0, 80) };
    }
    if (!TEST_USERNAME || !TEST_PASSWORD) {
        return { status: "skipped_missing_chromium_test_credentials", currentRoute: CurrentRoute.slice(0, 80) };
    }
    if (!AuthFrame || !await AuthFrame.locator("#AccountForm").isVisible().catch(() => false)) {
        return { status: "active_auth_frame_not_visible", currentRoute: CurrentRoute.slice(0, 80) };
    }

    await AuthFrame.locator("#LoginTab").click();
    await AuthFrame.locator("#UsernameInput").fill(TEST_USERNAME);
    await AuthFrame.locator("#PasswordInput").fill(TEST_PASSWORD);
    await AuthFrame.locator("#AccountSubmit").click();
    await Page.waitForTimeout(6500);

    try {
        CurrentRoute = await Page.evaluate(() => String(window.StoryShell?.GetCurrentRoute?.() || ""));
    } catch {}
    const AuthStillActive = CurrentRoute.split("?")[0] === "auth.html";
    const Result = {
        status: AuthStillActive ? "login_not_completed" : "logged_in",
        currentRoute: CurrentRoute.slice(0, 80)
    };
    if (AuthStillActive) {
        Result.message = await AuthFrame.locator("#AccountStatus").innerText().catch(() => "");
        Result.message = String(Result.message || "").replace(/\s+/g, " ").slice(0, 200);
    }
    return Result;
}

async function CaptureGradientPatchCheck(Frame, Selector, Label) {
    const Locator = Frame.locator(Selector).first();
    const Count = await Locator.count().catch(() => 0);
    if (!Count || !await Locator.isVisible().catch(() => false)) {
        return { label: Label, selector: Selector, status: "not_visible" };
    }
    try {
        const First = await Locator.screenshot({ animations: "disabled", timeout: 7000 });
        await Frame.page().waitForTimeout(350);
        const Second = await Locator.screenshot({ animations: "disabled", timeout: 7000 });
        const FirstHash = crypto.createHash("sha256").update(First).digest("hex");
        const SecondHash = crypto.createHash("sha256").update(Second).digest("hex");
        return {
            label: Label,
            selector: Selector,
            status: "captured",
            identicalPixels: FirstHash === SecondHash,
            firstSha256: FirstHash,
            secondSha256: SecondHash
        };
    } catch (ErrorValue) {
        return { label: Label, selector: Selector, status: "capture_failed", error: SafeError(ErrorValue) };
    }
}

async function RunGradientCoverageAudit(Page) {
    const Routes = [];
    const PatchChecks = [];
    const Failures = [];
    let StageId = "";

    async function VisitRoute(Route, FileName, Label, Selectors) {
        const Navigate = await Page.evaluate(Value =>
            Boolean(window.StoryShell?.Navigate?.(Value)), Route
        ).catch(() => false);
        if (!Navigate) {
            Failures.push({ route: Route, reason: "shell_navigation_not_available" });
            return null;
        }

        await Page.waitForFunction(File => {
            const Current = String(window.StoryShell?.GetCurrentRoute?.() || "").split("?")[0];
            return Current === File || Current.endsWith("/" + File);
        }, FileName, { timeout: 30000 });
        const Frame = await WaitForRoute(Page, FileName, 25000);
        await Frame.locator("body").waitFor({ state: "visible", timeout: 12000 });
        await Page.waitForTimeout(1100);
        await AttachVisualTrace(Frame);

        const Inventory = await Frame.evaluate(() => {
            const Elements = Array.from(document.querySelectorAll("*"));
            const IsGradient = Value => /(?:repeating-)?(?:linear|radial|conic)-gradient\s*\(/i.test(String(Value || ""));
            const NativeElementGradients = Elements.filter(Element =>
                IsGradient(getComputedStyle(Element).backgroundImage)
            ).length;
            const NativePseudoGradients = Elements.reduce((Count, Element) => {
                return Count
                    + Number(IsGradient(getComputedStyle(Element, "::before").backgroundImage))
                    + Number(IsGradient(getComputedStyle(Element, "::after").backgroundImage));
            }, 0);
            return {
                path: location.pathname,
                bodyClass: String(document.body?.className || "").slice(0, 160),
                moduleVersion: window.GlobalModule?.version || "",
                moduleTagger: document.documentElement.dataset.storyGradientTagger || "",
                decodedElementSnapshots: document.querySelectorAll('[data-story-gradient-cache="ready"]').length,
                pendingElementSnapshots: document.querySelectorAll('[data-story-gradient-cache="pending"]').length,
                cachedBeforePseudoLayers: document.querySelectorAll('[data-story-gradient-before-cache="global-module"]').length,
                cachedAfterPseudoLayers: document.querySelectorAll('[data-story-gradient-after-cache="global-module"]').length,
                nativeElementGradients: NativeElementGradients,
                nativePseudoGradients: NativePseudoGradients,
                moduleReportedSnapshots: window.GlobalModule?.gradients?.rasterizedElements?.() ?? null
            };
        });

        await EmitScreenshot(Page, "gradient-" + Label);
        for (const [Selector, Name] of Selectors) {
            const Check = await CaptureGradientPatchCheck(Frame, Selector, Label + ":" + Name);
            PatchChecks.push(Check);
        }
        const Trace = await Frame.evaluate(() => window.__storyRewriteChromiumTrace?.stop?.() || null);
        Routes.push({ route: Route, label: Label, inventory: Inventory, visualTrace: Trace });
        return Frame;
    }

    await VisitRoute("main.html", "main.html", "home", [
        [".HomeHero", "home-hero"],
        [".HomeHeroGlow", "home-hero-glow"],
        [".StatCard", "home-stat-card"],
        [".TopBar", "home-topbar"]
    ]);

    const LevelsFrame = await VisitRoute("levels.html", "levels.html", "chapter-map", [
        [".GameSelectHeader", "chapter-map-header"],
        [".WorldStripPanel", "world-strip"],
        [".StageMapArea", "chapter-route-map"],
        [".StageBriefing", "stage-briefing"],
        [".WorldTab", "chapter-world-tab"],
        [".StageNode", "chapter-stage-node"]
    ]);
    if (LevelsFrame) {
        StageId = await LevelsFrame.locator("[data-stage-node]:not([disabled])")
            .first().getAttribute("data-stage-node").catch(() => "");
    }

    if (StageId) {
        const DialogFrame = await VisitRoute(
            "dialog.html?stage=" + encodeURIComponent(StageId),
            "dialog.html",
            "challenge",
            [
                [".GameScene", "challenge-scene"],
                ["#Illustration", "challenge-illustration"],
                [".SidebarTop", "challenge-sidebar"]
            ]
        );

        if (DialogFrame) {
            const OverlayIds = [
                ["CompleteOverlay", "level-complete"],
                ["GameOverOverlay", "game-over"],
                ["TravelOverlay", "travel-transition"],
                ["ChapterOverlay", "chapter-ending"],
                ["TbcOverlay", "to-be-continued"]
            ];
            await DialogFrame.evaluate(() => {
                const Art = document.getElementById("ChapterArt");
                if (Art && !Art.querySelector(".GameScene")) {
                    Art.innerHTML = typeof BuildSceneVisual === "function"
                        ? BuildSceneVisual("chapter")
                        : '<div class="GameScene SceneTheme-fromville"><div class="SceneAtmosphere"></div><div class="SceneGeometry"></div><div class="SceneEyes"></div></div>';
                }
            });

            for (const [Id, Label] of OverlayIds) {
                await DialogFrame.evaluate(OverlayId => {
                    document.querySelectorAll(".Overlay.Show").forEach(Element => Element.classList.remove("Show"));
                    const Overlay = document.getElementById(OverlayId);
                    if (Overlay) Overlay.classList.add("Show");
                }, Id);
                await Page.waitForTimeout(650);
                const Selector = "#" + Id + " .OverlayCard";
                PatchChecks.push(await CaptureGradientPatchCheck(DialogFrame, Selector, "ending:" + Label));
                if (Id === "ChapterOverlay") {
                    PatchChecks.push(await CaptureGradientPatchCheck(
                        DialogFrame, "#ChapterArt .GameScene", "ending:chapter-scene-art"
                    ));
                }
                await EmitScreenshot(Page, "gradient-ending-" + Label);
            }
            await DialogFrame.evaluate(() => {
                document.querySelectorAll(".Overlay.Show").forEach(Element => Element.classList.remove("Show"));
            });
            await Page.waitForTimeout(250);
            const EndingInventory = await DialogFrame.evaluate(() => ({
                cachedSceneBeforeLayers: document.querySelectorAll('.GameScene[data-story-gradient-before-cache="global-module"]').length,
                cachedSceneAfterLayers: document.querySelectorAll('.GameScene[data-story-gradient-after-cache="global-module"]').length,
                decodedElementSnapshots: document.querySelectorAll('[data-story-gradient-cache="ready"]').length
            }));
            Routes.push({ route: "dialog.html?stage=" + encodeURIComponent(StageId), label: "challenge-endings", inventory: EndingInventory });
        }
    } else {
        Failures.push({ route: "dialog.html", reason: "no_unlocked_stage_found_on_chapter_map" });
    }

    const Captured = PatchChecks.filter(Check => Check.status === "captured").length;
    const Stable = PatchChecks.filter(Check => Check.status === "captured" && Check.identicalPixels).length;
    return {
        status: Failures.length === 0 && Routes.length >= 3 ? "gradient_routes_audited" : "gradient_audit_partial",
        stageId: StageId || null,
        routes: Routes,
        patchChecks: PatchChecks,
        patchSummary: { captured: Captured, identicalPixels: Stable, changedPixels: Captured - Stable },
        failures: Failures
    };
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
        await EmitScreenshot(Page, "multiplayer-before-temporary-room");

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
            await EmitScreenshot(Page, "multiplayer-temporary-room-created");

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
        await Page.waitForTimeout(1200);
        const InitialRoute = await Page.evaluate(() => String(window.StoryShell?.GetCurrentRoute?.() || ""));
        let AuthFrame = null;
        if (InitialRoute.split("?")[0] === "auth.html") {
            AuthFrame = await WaitForRoute(Page, "auth.html", 25000);
            await AuthFrame.locator("#AccountForm").waitFor({ state: "visible", timeout: 15000 });
        }
        Report.publicPage = {
            requested: AuthUrl,
            responseStatus: AuthResponse?.status() ?? null,
            finalUrl: Page.url(),
            shellRoute: InitialRoute.slice(0, 100),
            title: await Page.title(),
            activeFrame: InitialRoute.split("?")[0]
        };
        await EmitScreenshot(Page, "production-auth-page");

        const Login = await LoginTestAccount(Page, AuthFrame);
        Report.testAccount = Login;
        if (["logged_in", "already_authenticated"].includes(Login.status)) {
            Report.gradientCoverage = await RunGradientCoverageAudit(Page);
            Report.gameplay = await RunGameInteractionTest(Page);
        } else {
            Report.gradientCoverage = {
                status: "blocked_until_active_account_route",
                reason: Login.status
            };
            Report.gameplay = {
                status: "blocked_until_test_account_login",
                reason: Login.status,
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
        Report.status = CompletedStatuses.has(Report.gameplay?.status)
            ? "chromium_multiplayer_test_completed"
            : "browser_started_multiplayer_test_not_completed";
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
    if (Report.status !== "chromium_multiplayer_test_completed") process.exitCode = 1;
}).catch(ErrorValue => {
    Log("FATAL", { error: SafeError(ErrorValue) });
    process.exitCode = 1;
});
