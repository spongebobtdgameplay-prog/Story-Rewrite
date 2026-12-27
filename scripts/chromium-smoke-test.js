#!/usr/bin/env node
"use strict";

// Real production-site browser diagnostics using Chromium hosted on this Render
// instance. No Browserbase session or mocked DOM is used; this opens the live production site.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { statfsSync } = require("node:fs");
const { chromium: PlaywrightChromium } = require("playwright-core");
const ChromiumBinaryModule = require("@sparticuz/chromium");
const ChromiumBinary = ChromiumBinaryModule.default || ChromiumBinaryModule;

const PREFIX = "[CHROMIUM_TEST]";
const MIB = 1024 * 1024;
const BASE_URL = String(
    process.env.CHROMIUM_TEST_BASE_URL || "https://www.storyrewritegame.com"
).trim().replace(/\/+$/, "");
const TEST_USERNAME = String(process.env.CHROMIUM_TEST_USERNAME || "").trim();
const TEST_PASSWORD = String(process.env.CHROMIUM_TEST_PASSWORD || "");
const RUN_TIMEOUT_MS = 120000;
const CHROMIUM_PROFILE_DIR = path.join(os.tmpdir(), "story-rewrite-chromium-profile");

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
    let RoomCode = "";
    let Outcome = null;
    let Cleanup = "not_required";

    try {
        await AttachVisualTrace(LobbyFrame);
        await EmitScreenshot(Page, "multiplayer-before-temporary-room");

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
                    explanation: "The site's own multiplayer verification is required. No trust pass is injected or bypassed.",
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
            RoomCode = String(await LobbyFrame.locator("#RoomCodeValue").innerText()).trim();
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

            const GameNavigation = await Page.evaluate(Code =>
                Boolean(window.StoryShell?.Navigate?.("dialog.html?room=" + encodeURIComponent(Code))),
                RoomCode
            );

            if (!GameNavigation) {
                Outcome = {
                    status: "temporary_room_created_game_navigation_failed",
                    roomCodeCreated: Boolean(RoomCode),
                    lobbyInitial: LobbyInitial,
                    lobbyVisualTrace: LobbyTrace
                };
            } else {
                let GameFrame = null;
                try {
                    GameFrame = await WaitForRoute(Page, "dialog.html", 25000);
                } catch (ErrorValue) {
                    Outcome = {
                        status: "temporary_room_created_game_page_not_loaded",
                        error: SafeError(ErrorValue),
                        lobbyInitial: LobbyInitial,
                        lobbyVisualTrace: LobbyTrace
                    };
                }

                if (GameFrame) {
                    await GameFrame.locator("#GameRoot").waitFor({ state: "visible", timeout: 18000 }).catch(() => {});
                    await Page.waitForTimeout(1500);
                    const Initial = await GameFrame.evaluate(() => ({
                        gameRootVisible: Boolean(document.getElementById("GameRoot")
                            && getComputedStyle(document.getElementById("GameRoot")).visibility !== "hidden"),
                        bodyClass: document.body.className,
                        globalModuleLoaded: Boolean(window.GlobalModule),
                        sentenceCount: document.querySelectorAll("#SentenceList .Sentence").length,
                        dockPresent: Boolean(document.getElementById("MultiplayerDock")),
                        chatInputPresent: Boolean(document.getElementById("GameChatInput")),
                        chatTogglePresent: Boolean(document.getElementById("ToggleGameChatButton")),
                        status: String(document.getElementById("StatusText")?.textContent || "").slice(0, 160)
                    }));

                    if (!Initial.gameRootVisible || Initial.sentenceCount === 0
                        || !Initial.chatInputPresent || !Initial.chatTogglePresent) {
                        Outcome = {
                            status: "temporary_room_created_match_not_started",
                            explanation: "The production lobby requires a second player before the host can start the story. The runner will not bypass that rule.",
                            initial: Initial,
                            lobbyInitial: LobbyInitial,
                            lobbyVisualTrace: LobbyTrace
                        };
                    } else {
                        await AttachVisualTrace(GameFrame);
                        await EmitScreenshot(Page, "multiplayer-before-actions");

                        const Toggle = GameFrame.locator("#ToggleGameChatButton");
                        await Toggle.click();
                        await Page.waitForTimeout(250);
                        const Expanded = await Toggle.getAttribute("aria-expanded");
                        const GameChatInput = GameFrame.locator("#GameChatInput");
                        await GameChatInput.fill("@StoryBot Chromium visual check");
                        await GameChatInput.press("Enter");
                        await GameFrame.locator(".StoryBotComposer").waitFor({ state: "visible", timeout: 8000 }).catch(() => {});
                        const Composer = GameFrame.locator(".StoryBotComposer").first();
                        const ComposerCreated = await Composer.count().then(Count => Count > 0).catch(() => false);
                        if (ComposerCreated) {
                            const ComposerInput = Composer.locator(".StoryBotQuestionInput");
                            await ComposerInput.fill("Checking the real multiplayer composer.");
                            await ComposerInput.fill("");
                        } else {
                            await GameChatInput.fill("Chromium typing check");
                            await GameChatInput.fill("");
                        }

                        await Toggle.click();
                        await Page.waitForTimeout(1200);
                        await Toggle.click();
                        await Page.waitForTimeout(2200);

                        const Trace = await GameFrame.evaluate(() =>
                            window.__storyRewriteChromiumTrace?.stop?.() || null
                        );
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
                        await EmitScreenshot(Page, "multiplayer-after-actions");

                        Outcome = {
                            status: "browser_actions_completed",
                            temporaryRoomCreated: true,
                            initial: Initial,
                            lobbyInitial: LobbyInitial,
                            chatExpandedAfterOpen: Expanded,
                            storyBotComposerCreated: ComposerCreated,
                            final: Final,
                            lobbyVisualTrace: LobbyTrace,
                            visualTrace: Trace
                        };
                    }
                }
            }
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
                        Cleanup = "room_destroyed_by_host_leave";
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
        if (Login.status === "logged_in") {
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
        Report.status = Report.gameplay?.status === "browser_actions_completed"
            ? "gameplay_browser_test_completed"
            : "browser_started_gameplay_not_completed";
        return Report;
    } catch (ErrorValue) {
        Report.status = "browser_test_error";
        Report.error = SafeError(ErrorValue);
        return Report;
    } finally {
        if (Context) await Context.close().catch(() => {});
        else if (Browser) await Browser.close().catch(() => {});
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
