#!/usr/bin/env node
"use strict";

// Real production-site browser diagnostics using Chromium hosted on this Render
// instance. No Browserbase, browser-minute plan, mocked DOM, or local HTML fixture.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { statfsSync } = require("node:fs");
const { chromium: PlaywrightChromium } = require("playwright-core");
const ChromiumBinaryModule = require("@sparticuz/chromium");
const ChromiumBinary = ChromiumBinaryModule.default || ChromiumBinaryModule;

const PREFIX = "[LOCAL_CHROMIUM_SMOKE]";
const MIB = 1024 * 1024;
const BASE_URL = String(
    process.env.LOCAL_CHROMIUM_TEST_BASE_URL || "https://www.storyrewritegame.com"
).trim().replace(/\/+$/, "");
const ROOM_CODE = String(process.env.LOCAL_CHROMIUM_TEST_ROOM_CODE || "")
    .trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
const TEST_USERNAME = String(process.env.LOCAL_CHROMIUM_TEST_USERNAME || "").trim();
const TEST_PASSWORD = String(process.env.LOCAL_CHROMIUM_TEST_PASSWORD || "");
const TRUST_PASS = String(process.env.LOCAL_CHROMIUM_TEST_TRUST_PASS || "").trim();
const RUN_TIMEOUT_MS = Math.max(30000, Math.min(
    150000,
    Number(process.env.LOCAL_CHROMIUM_TEST_TIMEOUT_MS || 120000)
));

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
        if (window.__storyRewriteLocalTrace) return true;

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

        window.__storyRewriteLocalTrace = {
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

async function LoginTestAccount(Page, AuthFrame) {
    if (!TEST_USERNAME || !TEST_PASSWORD) {
        return { status: "skipped_missing_render_environment_credentials" };
    }

    await AuthFrame.locator("#LoginTab").click();
    await AuthFrame.locator("#UsernameInput").fill(TEST_USERNAME);
    await AuthFrame.locator("#PasswordInput").fill(TEST_PASSWORD);
    await AuthFrame.locator("#AccountSubmit").click();
    await Page.waitForTimeout(6500);

    let CurrentRoute = "";
    try {
        CurrentRoute = await Page.evaluate(() => String(window.StoryShell?.GetCurrentRoute?.() || ""));
    } catch {}
    const AuthStillOpen = Page.frames().some(Child => {
        try { return new URL(Child.url()).pathname.split("/").pop().toLowerCase() === "auth.html"; }
        catch { return false; }
    });
    const Result = {
        status: AuthStillOpen ? "login_not_completed" : "logged_in",
        currentRoute: CurrentRoute.slice(0, 80)
    };
    if (AuthStillOpen) {
        Result.message = await AuthFrame.locator("#AccountStatus").innerText().catch(() => "");
        Result.message = String(Result.message || "").replace(/\s+/g, " ").slice(0, 200);
    }
    return Result;
}

async function RunGameInteractionTest(Page, TestContext) {
    if (!TEST_USERNAME || !TEST_PASSWORD) {
        return { status: "blocked_missing_test_account_credentials" };
    }
    if (!ROOM_CODE) {
        return { status: "blocked_missing_test_room_code" };
    }

    if (TRUST_PASS) {
        await Page.addInitScript(({ username, token }) => {
            if (location.hostname !== "www.storyrewritegame.com"
                && location.hostname !== "storyrewritegame.com") return;
            try {
                localStorage.setItem("StoryRewriteMultiplayerTrustPassV1", JSON.stringify({
                    username,
                    token,
                    expiresAt: Date.now() + 25 * 24 * 60 * 60 * 1000
                }));
            } catch {}
        }, { username: TEST_USERNAME, token: TRUST_PASS });
    }

    const Route = "dialog.html?room=" + encodeURIComponent(ROOM_CODE);
    const Navigation = await Page.evaluate(Target => {
        return Boolean(window.StoryShell?.Navigate?.(Target));
    }, Route);
    if (!Navigation) return { status: "failed_shell_navigation" };

    const GameFrame = await WaitForRoute(Page, "dialog.html", 25000);
    await GameFrame.locator("#GameRoot").waitFor({ state: "visible", timeout: 18000 });
    await GameFrame.locator("#SentenceList").waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
    await Page.waitForTimeout(4500);

    const Initial = await GameFrame.evaluate(() => ({
        bodyClass: document.body.className,
        globalModuleLoaded: Boolean(window.GlobalModule),
        sentenceCount: document.querySelectorAll("#SentenceList .Sentence").length,
        dockPresent: Boolean(document.getElementById("MultiplayerDock")),
        dockHidden: Boolean(document.getElementById("MultiplayerDock")?.classList.contains("Hidden")),
        chatInputPresent: Boolean(document.getElementById("GameChatInput")),
        chatTogglePresent: Boolean(document.getElementById("ToggleGameChatButton")),
        roomLabel: String(document.getElementById("MultiplayerRoomLabel")?.textContent || ""),
        status: String(document.getElementById("StatusText")?.textContent || "").slice(0, 160),
        securityOverlayVisible: Boolean(
            document.getElementById("RoomTurnstileContainer")
            && !document.getElementById("RoomTurnstileContainer").classList.contains("Hidden")
        ),
        sessionConflictVisible: Boolean(
            document.getElementById("MultiplayerSessionConflict")
            && !document.getElementById("MultiplayerSessionConflict").classList.contains("Hidden")
        )
    }));

    if (Initial.securityOverlayVisible) {
        return { status: "blocked_turnstile_requires_human_verification", initial: Initial };
    }
    if (!Initial.chatInputPresent || !Initial.chatTogglePresent || Initial.sentenceCount === 0) {
        return { status: "gameplay_ui_not_ready", initial: Initial };
    }

    await AttachVisualTrace(GameFrame);
    await EmitScreenshot(Page, "multiplayer-before-actions");

    const Toggle = GameFrame.locator("#ToggleGameChatButton");
    await Toggle.click();
    await Page.waitForTimeout(250);
    const Expanded = await Toggle.getAttribute("aria-expanded");
    const ChatInput = GameFrame.locator("#GameChatInput");
    await ChatInput.fill("@StoryBot local Chromium visual check");
    await ChatInput.press("Enter");
    await GameFrame.locator(".StoryBotComposer").waitFor({ state: "visible", timeout: 8000 }).catch(() => {});
    const Composer = GameFrame.locator(".StoryBotComposer").first();
    const ComposerCreated = await Composer.count().then(Count => Count > 0).catch(() => false);
    if (ComposerCreated) {
        const ComposerInput = Composer.locator(".StoryBotQuestionInput");
        await ComposerInput.fill("Checking the real multiplayer composer.");
        await ComposerInput.fill("");
    } else {
        await ChatInput.fill("Local Chromium typing check");
        await ChatInput.fill("");
    }

    await Toggle.click();
    await Page.waitForTimeout(1800);
    await Toggle.click();
    await Page.waitForTimeout(3800);

    const Trace = await GameFrame.evaluate(() => window.__storyRewriteLocalTrace?.stop?.() || null);
    await EmitScreenshot(Page, "multiplayer-after-actions");

    const Final = await GameFrame.evaluate(() => ({
        bodyClass: document.body.className,
        globalModuleLoaded: Boolean(window.GlobalModule),
        sentenceCount: document.querySelectorAll("#SentenceList .Sentence").length,
        dockHidden: Boolean(document.getElementById("MultiplayerDock")?.classList.contains("Hidden")),
        chatInputPresent: Boolean(document.getElementById("GameChatInput")),
        storyBotComposerCount: document.querySelectorAll("#GameChatMessages .StoryBotComposer").length,
        chatMessageCount: document.querySelectorAll("#GameChatMessages .ChatMessage").length,
        status: String(document.getElementById("StatusText")?.textContent || "").slice(0, 160)
    }));

    return {
        status: "browser_actions_completed",
        initial: Initial,
        chatExpandedAfterOpen: Expanded,
        storyBotComposerCreated: ComposerCreated,
        final: Final,
        visualTrace: Trace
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
    let Page = null;
    const Timer = setTimeout(() => {
        console.error(PREFIX + " hard timeout reached; exiting.");
        process.exit(2);
    }, RUN_TIMEOUT_MS);
    Timer.unref?.();

    try {
        const Resources = BuildResourceReport();
        Report.resources = Resources;
        Log("RESOURCE_PREFLIGHT", Resources);
        if (!Resources.sufficient) {
            Report.status = "insufficient_server_resources";
            return Report;
        }

        const ExecutablePath = await ChromiumBinary.executablePath();
        Browser = await PlaywrightChromium.launch({
            headless: true,
            executablePath: ExecutablePath,
            args: ChromiumBinary.args,
            timeout: 30000
        });
        Report.chromiumVersion = Browser.version();
        Log("BROWSER_LAUNCHED", {
            chromiumVersion: Report.chromiumVersion,
            executableReady: Boolean(ExecutablePath),
            processIsolation: "separate child process"
        });

        const Context = await Browser.newContext({
            viewport: { width: 1280, height: 820 },
            deviceScaleFactor: 1,
            colorScheme: "dark"
        });
        Page = await Context.newPage();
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
                    url: Request.url().slice(0, 300),
                    error: String(Request.failure()?.errorText || "").slice(0, 120)
                });
            }
        });
        Page.on("response", Response => {
            if (Response.status() >= 500 && ServerErrors.length < 80) {
                ServerErrors.push({
                    status: Response.status(),
                    url: Response.url().slice(0, 300)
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
        if (Login.status === "logged_in" && ROOM_CODE) {
            Report.gameplay = await RunGameInteractionTest(Page, { context: Context });
        } else if (Login.status === "logged_in") {
            Report.gameplay = { status: "blocked_missing_test_room_code" };
        } else {
            Report.gameplay = {
                status: "blocked_until_test_account_login",
                requiredEnvironment: [
                    "LOCAL_CHROMIUM_TEST_USERNAME",
                    "LOCAL_CHROMIUM_TEST_PASSWORD",
                    "LOCAL_CHROMIUM_TEST_ROOM_CODE"
                ],
                trustPassOptionalEnvironment: TRUST_PASS ? "configured" : "not_configured"
            };
        }

        Report.browserErrors = {
            console: ConsoleErrors,
            page: PageErrors,
            failedRequests: FailedRequests,
            server5xx: ServerErrors
        };
        Report.status = Report.gameplay?.status === "browser_actions_completed"
            ? "gameplay_browser_test_completed"
            : "browser_started_gameplay_not_completed";
        return Report;
    } catch (ErrorValue) {
        Report.status = "browser_test_error";
        Report.error = SafeError(ErrorValue);
        return Report;
    } finally {
        if (Browser) await Browser.close().catch(() => {});
        Report.durationMs = Date.now() - StartedAt;
        Report.finishedAt = new Date().toISOString();
        Log("RESULT", Report);
        clearTimeout(Timer);
    }
}

Run().then(Report => {
    if (Report.status !== "gameplay_browser_test_completed") process.exitCode = 1;
}).catch(ErrorValue => {
    Log("FATAL", { error: SafeError(ErrorValue) });
    process.exitCode = 1;
});
