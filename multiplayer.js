function EnsureStoryLifeHeartVisuals() {
    if (document.head.querySelector('style[data-story-life-hearts="1"]')) return;

    const Style = document.createElement("style");
    Style.setAttribute("data-story-life-hearts", "1");
    Style.textContent = `
        .LifeHeart.StoryHeartActive {
            color: #ff1738 !important;
            transform-origin: center;
            animation: StoryRewriteLifeHeartPulse .86s cubic-bezier(.34,1.56,.64,1) infinite !important;
            will-change: transform, filter;
        }
        .LifeHeart.StoryHeartActive svg,
        .LifeHeart.StoryHeartActive path {
            fill: #ff1738 !important;
            color: #ff1738 !important;
        }
        .LifeHeart.StoryHeartEmpty,
        .LifeHeart.StoryHeartEmpty svg,
        .LifeHeart.StoryHeartEmpty path {
            color: #6d625d !important;
        }
        .LifeHeart.StoryHeartEmpty svg,
        .LifeHeart.StoryHeartEmpty path {
            fill: #6d625d !important;
        }
        .LifeHeart.StoryHeartEmpty {
            animation: none !important;
            filter: none !important;
        }
        .LifeHeart.StoryHeartActive svg {
            filter:
                drop-shadow(0 0 3px rgba(255, 23, 56, .9))
                drop-shadow(0 0 8px rgba(255, 23, 56, .7))
                drop-shadow(0 0 16px rgba(255, 23, 56, .45));
        }
        .LivesHearts .LifeHeart.StoryHeartActive:nth-child(2) {
            animation-delay: .14s !important;
        }
        .LivesHearts .LifeHeart.StoryHeartActive:nth-child(3) {
            animation-delay: .28s !important;
        }
        @keyframes StoryRewriteLifeHeartPulse {
            0%, 100% { transform: scale(1); filter: brightness(1); }
            10% { transform: scale(1.06); filter: brightness(1.08); }
            20% { transform: scale(1.24); filter: brightness(1.34); }
            32% { transform: scale(1.03); filter: brightness(1.05); }
            43% { transform: scale(1.14); filter: brightness(1.2); }
            56% { transform: scale(1); filter: brightness(1); }
        }
    `;
    document.head.appendChild(Style);
}

let MultiplayerSocket = null;
let MultiplayerState = null;
let CurrentProfile = null;
let LocalReady = false;
let MultiplayerReadyPromise = null;
let MultiplayerReconnectPromise = null;
let MultiplayerWarmupPromise = null;
let MultiplayerWarmupCompletedAt = 0;
let MultiplayerWarmupPending = false;
let MultiplayerShellActive = false;
let SocketClientPromise = null;
let StartingRoom = false;
let RoomNoticeFadeTimer = 0;
let RoomNoticeHideTimer = 0;
let MultiplayerRenderedRoomCode = "";

let RoomTurnstileWidgetId = null;
let RoomTurnstilePendingResolve = null;
let RoomTurnstilePendingReject = null;
let RoomTurnstileRequestTimer = 0;
let RoomTurnstileMountedForRequest = false;
let RoomSecurityPreviousFocus = null;
let RoomTrustPassPromise = null;
let RoomTrustPassMemory = null;

const ROOM_TRUST_PASS_STORAGE_KEY = "StoryRewriteMultiplayerTrustPassV1";

function SetRoomSecurityStatus(Text, State = "info") {
    const Status = ById("RoomTurnstileStatus");
    if (!Status) return;
    Status.textContent = String(Text || "");
    Status.dataset.state = String(State || "info");
}

function OpenRoomSecurityOverlay() {
    const Overlay = ById("RoomTurnstileContainer");
    if (!Overlay) throw new Error("The browser verification panel is missing. Refresh and try again.");
    RoomSecurityPreviousFocus = document.activeElement;
    Overlay.classList.remove("Hidden");
    Overlay.setAttribute("aria-hidden", "false");
    Overlay.setAttribute("aria-busy", "true");
    SetRoomSecurityStatus("Complete the Cloudflare check to continue.", "info");
    window.requestAnimationFrame(() => ById("RoomTurnstileCloseButton")?.focus({ preventScroll: true }));
}

function CloseRoomSecurityOverlay() {
    const Overlay = ById("RoomTurnstileContainer");
    if (!Overlay || Overlay.classList.contains("Hidden")) return;
    Overlay.classList.add("Hidden");
    Overlay.setAttribute("aria-hidden", "true");
    Overlay.setAttribute("aria-busy", "false");
    const Previous = RoomSecurityPreviousFocus;
    RoomSecurityPreviousFocus = null;
    if (Previous?.isConnected && typeof Previous.focus === "function") {
        window.requestAnimationFrame(() => Previous.focus({ preventScroll: true }));
    }
}

function ClearRoomTurnstileRequest() {
    if (RoomTurnstileRequestTimer) window.clearTimeout(RoomTurnstileRequestTimer);
    RoomTurnstileRequestTimer = 0;
    RoomTurnstilePendingResolve = null;
    RoomTurnstilePendingReject = null;
    RoomTurnstileMountedForRequest = false;
}

function CompleteRoomTurnstileRequest(Token) {
    const SafeToken = String(Token || "").trim();
    if (!SafeToken || !RoomTurnstilePendingResolve) return;
    const Resolve = RoomTurnstilePendingResolve;
    if (RoomTurnstileRequestTimer) window.clearTimeout(RoomTurnstileRequestTimer);
    RoomTurnstileRequestTimer = 0;
    RoomTurnstilePendingResolve = null;
    RoomTurnstilePendingReject = null;
    SetRoomSecurityStatus("Check complete. Securing this browser...", "working");
    Resolve(SafeToken);
}

function FailRoomTurnstileRequest(Error) {
    if (!RoomTurnstilePendingReject) return;
    const Reject = RoomTurnstilePendingReject;
    if (RoomTurnstileRequestTimer) window.clearTimeout(RoomTurnstileRequestTimer);
    RoomTurnstileRequestTimer = 0;
    RoomTurnstilePendingResolve = null;
    RoomTurnstilePendingReject = null;
    CloseRoomSecurityOverlay();
    Reject(Error instanceof Error ? Error : new Error("The security check could not be completed."));
}

function MountRoomTurnstile() {
    if (!RoomTurnstilePendingResolve || !window.turnstile) return false;
    if (RoomTurnstileMountedForRequest) return true;
    const Widget = ById("RoomTurnstileWidget");
    if (!Widget) {
        FailRoomTurnstileRequest(new Error("The verification panel is missing. Refresh and try again."));
        return false;
    }

    try {
        if (RoomTurnstileWidgetId === null) {
            RoomTurnstileWidgetId = window.turnstile.render(Widget, {
                sitekey: "0x4AAAAAAGGFz5TIyJ7WoKVe",
                theme: "auto",
                action: "multiplayer",
                callback: CompleteRoomTurnstileRequest,
                "expired-callback": () => {
                    FailRoomTurnstileRequest(new Error("The one-time check expired. Try again."));
                },
                "error-callback": () => {
                    FailRoomTurnstileRequest(new Error("Cloudflare verification could not load. Try again."));
                }
            });
        } else {
            window.turnstile.reset(RoomTurnstileWidgetId);
        }
        RoomTurnstileMountedForRequest = true;
        return true;
    } catch (Error) {
        FailRoomTurnstileRequest(new Error("Cloudflare verification could not load. Try again."));
        return false;
    }
}

window.StoryRoomTurnstileReady = function() {
    MountRoomTurnstile();
};

function RequestRoomTurnstileToken() {
    OpenRoomSecurityOverlay();

    return new Promise((Resolve, Reject) => {
        if (RoomTurnstilePendingResolve) {
            Reject(new Error("A verification check is already running."));
            return;
        }

        RoomTurnstilePendingResolve = Resolve;
        RoomTurnstilePendingReject = Reject;
        RoomTurnstileMountedForRequest = false;
        RoomTurnstileRequestTimer = window.setTimeout(() => {
            FailRoomTurnstileRequest(new Error("The security check timed out. Try again."));
        }, 180000);

        const StartedAt = Date.now();
        const WaitForTurnstile = () => {
            if (!RoomTurnstilePendingResolve) return;
            if (MountRoomTurnstile()) return;
            if (Date.now() - StartedAt >= 15000) {
                FailRoomTurnstileRequest(new Error("Cloudflare verification did not load. Check your connection and try again."));
                return;
            }
            window.setTimeout(WaitForTurnstile, 200);
        };
        WaitForTurnstile();
    });
}

function ResetRoomTurnstile() {
    if (RoomTurnstileWidgetId !== null && window.turnstile) {
        try { window.turnstile.reset(RoomTurnstileWidgetId); } catch {}
    }
    CloseRoomSecurityOverlay();
}

function ReadRoomTrustPass() {
    const Username = String(CurrentProfile?.username || "").trim().toLowerCase();
    if (
        RoomTrustPassMemory &&
        String(RoomTrustPassMemory.username || "").trim().toLowerCase() === Username &&
        RoomTrustPassMemory.expiresAt > Date.now() + 60000
    ) {
        return RoomTrustPassMemory;
    }

    try {
        const Saved = JSON.parse(localStorage.getItem(ROOM_TRUST_PASS_STORAGE_KEY) || "null");
        const Username = String(CurrentProfile?.username || "").trim().toLowerCase();
        if (
            Saved &&
            String(Saved.username || "").trim().toLowerCase() === Username &&
            /^srt_[A-Za-z0-9_-]{40,64}$/.test(String(Saved.token || "")) &&
            Number(Saved.expiresAt) > Date.now() + 60000
        ) {
            RoomTrustPassMemory = Saved;
            return Saved;
        }
    } catch {}

    ClearRoomTrustPass();
    return null;
}

function SaveRoomTrustPass(Token, ExpiresAt) {
    const Username = String(CurrentProfile?.username || "").trim();
    const Expiry = new Date(ExpiresAt).getTime();
    const SafeToken = String(Token || "");
    if (!Username || !/^srt_[A-Za-z0-9_-]{40,64}$/.test(SafeToken) || !Number.isFinite(Expiry) || Expiry <= Date.now()) {
        throw new Error("The server returned an invalid multiplayer verification pass.");
    }

    const Saved = { username: Username, token: SafeToken, expiresAt: Expiry };
    const Serialized = JSON.stringify(Saved);
    try {
        localStorage.setItem(ROOM_TRUST_PASS_STORAGE_KEY, Serialized);
        const ReadBack = JSON.parse(localStorage.getItem(ROOM_TRUST_PASS_STORAGE_KEY) || "null");
        if (
            !ReadBack ||
            String(ReadBack.username || "").trim().toLowerCase() !== Username.toLowerCase() ||
            ReadBack.token !== SafeToken ||
            Number(ReadBack.expiresAt) !== Expiry
        ) {
            throw new Error("Storage read-back did not match.");
        }
    } catch {
        RoomTrustPassMemory = null;
        try { localStorage.removeItem(ROOM_TRUST_PASS_STORAGE_KEY); } catch {}
        throw new Error("This browser could not save the multiplayer verification. Allow site storage for Story Rewrite and try again.");
    }

    RoomTrustPassMemory = Saved;
    return Saved;
}

function ClearRoomTrustPass() {
    RoomTrustPassMemory = null;
    try { localStorage.removeItem(ROOM_TRUST_PASS_STORAGE_KEY); } catch {}
}

async function CreateRoomTrustPass() {
    const ExistingPass = ReadRoomTrustPass();
    let ExistingPassResult = null;

    try {
        ExistingPassResult = await ApiRequest("/api/room/challenge", {
            method: "POST",
            body: JSON.stringify({ trustPass: ExistingPass?.token || "" })
        });
    } catch (Error) {
        if (Error?.status !== 428 || Error?.data?.challengeRequired !== true) throw Error;
    }

    if (ExistingPassResult?.ok && ExistingPassResult?.trusted === true) {
        CloseRoomSecurityOverlay();
        return ExistingPass?.token || "";
    }

    const TurnstileToken = await RequestRoomTurnstileToken();
    SetRoomSecurityStatus("Turnstile passed. Saving this browser's verification...", "working");

    const Issued = await ApiRequest("/api/room/challenge", {
        method: "POST",
        body: JSON.stringify({ turnstileToken: TurnstileToken })
    });
    if (!Issued?.ok || Issued.trusted !== true || !Issued.trustPass || !Issued.expiresAt) {
        throw new Error(Issued?.error || "The server did not issue this browser's multiplayer verification.");
    }

    SaveRoomTrustPass(Issued.trustPass, Issued.expiresAt);
    SetRoomSecurityStatus("Verified. This browser is remembered for 30 days.", "success");
    CloseRoomSecurityOverlay();
    return Issued.trustPass;
}

function EnsureRoomTrustPass(ForceRefresh = false) {
    if (!ForceRefresh) {
        const Saved = ReadRoomTrustPass();
        if (Saved) return Promise.resolve(Saved.token);
    }

    if (RoomTrustPassPromise) return RoomTrustPassPromise;
    let Wrapped;
    Wrapped = CreateRoomTrustPass()
        .catch(Error => {
            CloseRoomSecurityOverlay();
            throw Error;
        })
        .finally(() => {
            if (RoomTrustPassPromise === Wrapped) RoomTrustPassPromise = null;
        });
    RoomTrustPassPromise = Wrapped;
    return Wrapped;
}

async function CreateRoomWithTrustPass() {
    let TrustPass = await EnsureRoomTrustPass();
    try {
        return await ApiRequest("/api/room/create", {
            method: "POST",
            body: JSON.stringify({ trustPass: TrustPass })
        });
    } catch (Error) {
        if (Error?.status !== 428 || Error?.data?.code !== "SECURITY_CHECK_REQUIRED") throw Error;
        ClearRoomTrustPass();
        TrustPass = await EnsureRoomTrustPass(true);
        return ApiRequest("/api/room/create", {
            method: "POST",
            body: JSON.stringify({ trustPass: TrustPass })
        });
    }
}

async function JoinRoomWithTrustPass(Code) {
    let TrustPass = await EnsureRoomTrustPass();
    let Result = await EmitWithAck("room:join", { code: Code, trustPass: TrustPass });
    if (!Result?.ok && Result?.code === "SECURITY_CHECK_REQUIRED") {
        ClearRoomTrustPass();
        TrustPass = await EnsureRoomTrustPass(true);
        Result = await EmitWithAck("room:join", { code: Code, trustPass: TrustPass });
    }
    return Result;
}

function SolveRoomProofOfWork(Challenge, DifficultyBits) {
    if (typeof window.Worker !== "function") {
        return Promise.reject(new Error("This browser cannot run the room security check."));
    }

    return new Promise((Resolve, Reject) => {
        let ProofWorker;
        let Finished = false;
        let Timeout;
        const Finish = (Error, Nonce) => {
            if (Finished) return;
            Finished = true;
            if (Timeout) window.clearTimeout(Timeout);
            try { ProofWorker?.terminate(); } catch {}
            if (Error) Reject(Error);
            else Resolve(Nonce);
        };

        Timeout = window.setTimeout(() => {
            Finish(new Error("The room security check took too long. Please try again."));
        }, 75000);

        try {
            ProofWorker = new Worker("room-proof-worker.js?v=20261226-room-proof1");
            ProofWorker.onmessage = Event => {
                const Result = Event?.data || {};
                if (Result.ok && typeof Result.nonce === "string") {
                    Finish(null, Result.nonce);
                } else if (Result.error) {
                    Finish(new Error(String(Result.error)));
                }
            };
            ProofWorker.onerror = () => {
                Finish(new Error("The room security check could not run. Please try again."));
            };
            ProofWorker.postMessage({
                challenge: String(Challenge || ""),
                difficultyBits: Math.max(1, Math.min(24, Math.trunc(Number(DifficultyBits) || 16)))
            });
        } catch (Error) {
            Finish(new Error("The room security check could not start. Please try again."));
        }
    });
}


const SOCKET_CLIENT_URL = "https://story-rewrite-backend.onrender.com/socket.io/socket.io.js";
const REQUIRED_MULTIPLAYER_SERVER_VERSION = 8;
const CHAT_MAX_LENGTH = 180;
const CHAT_HISTORY_LIMIT = 100;

window.addEventListener("DOMContentLoaded", () => {
    EnsureLobbyEnhancements();
    BindUi();
    SyncThinkConsoleButton();

    // Avoid even the public multiplayer warmup while signed out.
    WarmMultiplayerDependencies().catch(() => {});
});

window.addEventListener("StoryShellActivate", Event => {
    const Route = String(Event?.detail?.route || "");
    if (!Route.startsWith("multiplayer.html")) return;
    MultiplayerShellActive = true;
    EnsureMultiplayerReady().then(async () => {
        SyncThinkConsoleButton(CurrentProfile);
        // The gameplay iframe can replace this persistent lobby socket when a
        // match starts. Rejoin the remembered room when the lobby becomes active.
        if (MultiplayerState?.code && typeof RejoinMultiplayerRoom === "function") {
            await RejoinMultiplayerRoom(MultiplayerSocket);
        }
        HideLobbyStatus();
        StoryAudio?.PlayMusic?.("lobby");
    }).catch(Error => {
        ShowLobbyStatus(FriendlyConnectionError(Error), false);
    });
});

window.addEventListener("StoryShellDeactivate", Event => {
    const Route = String(Event?.detail?.route || "");
    if (!Route.startsWith("multiplayer.html")) return;
    // The shell owns the shared soundtrack. Deactivating this persistent
    // iframe must not stop music on the page that is becoming active.
    MultiplayerShellActive = false;
});


function ById(Id) {
    return document.getElementById(Id);
}

function SyncThinkConsoleButton(Profile = null) {
    const Button = ById("ThinkConsoleButton");
    if (!Button) return;
    const CachedProfile = Profile || GetLastKnownProfileResult()?.profile || null;
    Button.hidden = !(
        typeof GetAuthToken === "function"
        && Boolean(GetAuthToken())
        && Boolean(CachedProfile?.username)
        && CachedProfile?.thinkAccess === true
    );
}

function On(Id, EventName, Handler) {
    const Element = ById(Id);
    if (!Element) return false;
    Element.addEventListener(EventName, Handler);
    return true;
}

function SetText(Id, Text) {
    const Element = ById(Id);
    if (Element) Element.textContent = Text;
}

function WarmMultiplayerDependencies() {
    if (typeof GetAuthToken !== "function" || !GetAuthToken()) {
        MultiplayerWarmupCompletedAt = 0;
        return Promise.resolve(null);
    }

    const Now = Date.now();
    if (MultiplayerWarmupPromise && (
        MultiplayerWarmupPending ||
        Now - MultiplayerWarmupCompletedAt < 30000
    )) return MultiplayerWarmupPromise;

    MultiplayerWarmupPending = true;
    let Failed = false;
    let Wrapped;
    Wrapped = EnsureBackendVersion()
        .then(Health => {
            MultiplayerWarmupCompletedAt = Date.now();
            return Health;
        })
        .catch(Error => {
            Failed = true;
            throw Error;
        })
        .finally(() => {
            if (MultiplayerWarmupPromise === Wrapped) {
                MultiplayerWarmupPending = false;
                if (Failed) MultiplayerWarmupPromise = null;
            }
        });
    MultiplayerWarmupPromise = Wrapped;
    return Wrapped;
}

function EnsureMultiplayerConnectionBadge() {
    const Header = document.querySelector(".ChatPanelHeader");
    if (!Header || Header.querySelector(".MultiplayerConnectionBadge")) return;

    const Badge = document.createElement("span");
    Badge.className = "MultiplayerConnectionBadge";
    Badge.id = "MultiplayerConnectionBadge";
    Badge.dataset.state = "offline";
    Badge.textContent = "OFFLINE";
    Header.appendChild(Badge);
}

function SetMultiplayerConnectionBadge(State) {
    EnsureMultiplayerConnectionBadge();
    const Badge = document.getElementById("MultiplayerConnectionBadge");
    if (!Badge) return;

    const Normalized = String(State || "offline").toLowerCase();
    Badge.dataset.state = Normalized;
    Badge.textContent =
        Normalized === "online" ? "ONLINE" :
        Normalized === "reconnecting" ? "RECONNECTING" :
        "OFFLINE";
}

function EnsureLobbyEnhancements() {
    EnsureMultiplayerConnectionBadge();
    const PlayerList = ById("PlayerList");

    if (PlayerList && !ById("PlayerCount")) {
        const Header = document.createElement("div");
        Header.className = "LobbyPlayersHeader";
        Header.innerHTML = '<h2>Players</h2><span id="PlayerCount">0 / 5</span>';
        PlayerList.before(Header);
    }

    let ChatPanel = ById("LobbyChatPanel");
    if (!ChatPanel) {
        ChatPanel = document.querySelector(".ChatPanel");
        if (ChatPanel) ChatPanel.id = "LobbyChatPanel";
    }

    if (ChatPanel && !ById("ToggleLobbyChatButton")) {
        const ExistingHeading = ChatPanel.querySelector("h2");
        const Header = document.createElement("div");
        Header.className = "ChatPanelHeader";

        if (ExistingHeading) Header.appendChild(ExistingHeading);
        else {
            const Heading = document.createElement("h2");
            Heading.textContent = "Group Chat";
            Header.appendChild(Heading);
        }

        const Toggle = document.createElement("button");
        Toggle.className = "ChatToggleButton";
        Toggle.id = "ToggleLobbyChatButton";
        Toggle.type = "button";
        Toggle.setAttribute("aria-label", "Hide chat");
        Toggle.setAttribute("aria-expanded", "true");
        Toggle.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5.5h14v10H9l-4 3v-13Z"></path><path d="M8 9h8M8 12h5"></path></svg>';
        Header.appendChild(Toggle);
        ChatPanel.prepend(Header);

        const ExistingMessages = ById("ChatMessages");
        const ExistingForm = ById("ChatForm");
        if (ExistingMessages && ExistingForm && !ChatPanel.querySelector(".ChatPanelBody")) {
            const Body = document.createElement("div");
            Body.className = "ChatPanelBody";
            ExistingMessages.before(Body);
            Body.appendChild(ExistingMessages);
            Body.appendChild(ExistingForm);
        }
    }

    const ChatInput = ById("ChatInput");
    if (ChatInput) ChatInput.maxLength = CHAT_MAX_LENGTH;
}

function SetMultiplayerSetupBackVisible(Visible) {
    ById("MultiplayerSetupBackButton")?.classList.toggle("Hidden", !Visible);
}

function BindUi() {
    On("CreateRoomButton", "click", CreateRoom);
    On("RoomTurnstileCancelButton", "click", () => FailRoomTurnstileRequest(new Error("Verification cancelled.")));
    On("RoomTurnstileCloseButton", "click", () => FailRoomTurnstileRequest(new Error("Verification cancelled.")));
    On("RoomTurnstileContainer", "click", Event => {
        if (Event.target === ById("RoomTurnstileContainer")) {
            FailRoomTurnstileRequest(new Error("Verification cancelled."));
        }
    });
    window.addEventListener("keydown", Event => {
        const Overlay = ById("RoomTurnstileContainer");
        if (Event.key === "Escape" && Overlay && !Overlay.classList.contains("Hidden")) {
            Event.preventDefault();
            FailRoomTurnstileRequest(new Error("Verification cancelled."));
        }
    });
    On("JoinRoomButton", "click", JoinRoom);
    On("CopyCodeButton", "click", CopyCode);
    On("ReadyButton", "click", ToggleReady);
    On("StartButton", "click", StartRoom);
    On("LeaveButton", "click", LeaveRoom);
    On("ChatForm", "submit", SendChat);
    On("ToggleLobbyChatButton", "click", ToggleLobbyChat);

    On("JoinCodeInput", "input", Event => {
        Event.target.value = Event.target.value
            .toUpperCase()
            .replace(/[^A-Z0-9]/g, "")
            .slice(0, 6);
    });
}

async function EnsureBackendVersion() {
    const Health = await ApiRequest("/api/health");
    const Version = Number(Health?.version || 0);

    if (!Health?.ok || !Health?.multiplayer) {
        throw new Error("The multiplayer server is not ready yet.");
    }

    if (Version < REQUIRED_MULTIPLAYER_SERVER_VERSION) {
        throw new Error("The multiplayer server is updating. Try again in a moment.");
    }

    return Health;
}

async function EnsureMultiplayerReady() {
    if (MultiplayerSocket?.connected && CurrentProfile) return MultiplayerSocket;

    // Share an in-progress initial connection among DOM startup, background
    // preloading, and later shell activations.
    if (MultiplayerReadyPromise) {
        const PendingInitialization = MultiplayerReadyPromise;
        try {
            const Socket = await PendingInitialization;
            if (MultiplayerReadyPromise === PendingInitialization) MultiplayerReadyPromise = null;
            return Socket;
        } catch (Error) {
            if (MultiplayerReadyPromise === PendingInitialization) MultiplayerReadyPromise = null;
            throw Error;
        }
    }

    // A persistent iframe can remain alive after leaving Multiplayer. Its
    // socket may be reconnecting even though the original initialization has
    // already completed, so wait for that reconnect before creating a new one.
    if (MultiplayerSocket && CurrentProfile && !MultiplayerSocket.connected) {
        if (MultiplayerSocket.active) {
            if (!MultiplayerReconnectPromise) {
                const ReconnectingSocket = MultiplayerSocket;
                MultiplayerReconnectPromise = WaitForSocketConnection(ReconnectingSocket, 20000)
                    .then(() => ReconnectingSocket)
                    .catch(Error => {
                        if (Error?.message === "Other Session found" || Error?.data?.code === "OTHER_SESSION_FOUND") {
                            throw Error;
                        }
                        if (MultiplayerSocket === ReconnectingSocket) {
                            ReconnectingSocket.removeAllListeners();
                            ReconnectingSocket.disconnect();
                            MultiplayerSocket = null;
                        }
                        return null;
                    })
                    .finally(() => {
                        MultiplayerReconnectPromise = null;
                    });
            }

            const ReconnectedSocket = await MultiplayerReconnectPromise;
            if (ReconnectedSocket?.connected) return ReconnectedSocket;
        } else {
            MultiplayerSocket.removeAllListeners();
            MultiplayerSocket.disconnect();
            MultiplayerSocket = null;
        }
    }

    if (!MultiplayerReadyPromise) {
        MultiplayerReadyPromise = InitializeMultiplayer();
    }

    const PendingInitialization = MultiplayerReadyPromise;
    try {
        const Socket = await PendingInitialization;
        if (MultiplayerReadyPromise === PendingInitialization) MultiplayerReadyPromise = null;
        return Socket;
    } catch (Error) {
        if (MultiplayerReadyPromise === PendingInitialization) MultiplayerReadyPromise = null;
        throw Error;
    }
}

async function InitializeMultiplayer() {
    // Check the local session marker before making any multiplayer request.
    // RequireAccount then confirms the HttpOnly session and refreshes the
    // server-derived Think permission hint through /api/me.
    const ProfileResult = await RequireAccount();
    CurrentProfile = ProfileResult.profile;
    SyncThinkConsoleButton(CurrentProfile);

    ShowLobbyStatus("Connecting to the game server...", null);
    await Promise.all([EnsureBackendVersion(), LoadSocketClient()]);

    if (MultiplayerSocket) {
        MultiplayerSocket.removeAllListeners();
        MultiplayerSocket.disconnect();
    }

    MultiplayerSocket = ConnectStorySocket();
    BindSocket(MultiplayerSocket);
    await WaitForSocketConnection(MultiplayerSocket, 20000);
    HideLobbyStatus();
    return MultiplayerSocket;
}

function LoadSocketClient() {
    if (typeof io === "function") return Promise.resolve();
    if (SocketClientPromise) return SocketClientPromise;

    SocketClientPromise = new Promise((Resolve, Reject) => {
        document.querySelectorAll('script[data-story-socket-client="1"]').forEach(Script => Script.remove());

        const Script = document.createElement("script");
        Script.src = `${SOCKET_CLIENT_URL}?v=8`;
        Script.async = true;
        Script.crossOrigin = "anonymous";
        Script.dataset.storySocketClient = "1";

        Script.addEventListener("load", () => {
            if (typeof io === "function") Resolve();
            else Reject(new Error("Socket.IO client did not initialize."));
        }, { once: true });

        Script.addEventListener("error", () => {
            SocketClientPromise = null;
            Reject(new Error("Could not load the multiplayer client."));
        }, { once: true });

        document.head.appendChild(Script);
    });

    return SocketClientPromise;
}

function WaitForSocketConnection(Socket, TimeoutMilliseconds) {
    if (Socket.connected) return Promise.resolve();

    return new Promise((Resolve, Reject) => {
        let Settled = false;

        const Finish = (Callback, Value) => {
            if (Settled) return;
            Settled = true;
            clearTimeout(Timeout);
            Socket.off("connect", OnConnect);
            Socket.off("connect_error", OnError);
            Callback(Value);
        };

        const OnConnect = () => Finish(Resolve);
        const OnError = Error => {
            ShowLobbyStatus(FriendlyConnectionError(Error), false);
            const Message = String(Error?.message || "");
            if (Message === "AUTH_REQUIRED" || Message === "DATABASE_UNAVAILABLE") {
                Finish(Reject, Error);
            }
        };

        const Timeout = setTimeout(() => {
            Finish(Reject, new Error("The multiplayer server did not connect in time."));
        }, TimeoutMilliseconds);

        Socket.on("connect", OnConnect);
        Socket.on("connect_error", OnError);
    });
}

function BindSocket(Socket) {
    if (typeof BindChatModerationSocket === "function") BindChatModerationSocket(Socket);

    Socket.on("connect", () => {
        SetMultiplayerConnectionBadge("online");
        if (!MultiplayerState) HideLobbyStatus();
    });

    Socket.on("disconnect", () => {
        SetMultiplayerConnectionBadge("reconnecting");
        if (MultiplayerState) ShowRoomStatus("Connection lost. Reconnecting...", false);
        else ShowLobbyStatus("Connection lost. Reconnecting...", false);
    });

    Socket.on("connect_error", Error => {
        SetMultiplayerConnectionBadge("reconnecting");
        const Message = FriendlyConnectionError(Error);
        if (MultiplayerState) ShowRoomStatus(Message, false);
        else ShowLobbyStatus(Message, false);
    });

    Socket.on("room:state", State => {
        const PreviousCount = MultiplayerState?.players?.length || 0;
        MultiplayerState = State;
        if ((State?.players?.length || 0) > PreviousCount && PreviousCount > 0) {
            StoryAudio?.PlaySound?.("join");
        }
        RenderRoom();
    });

    Socket.on("room:chat", Message => {
        if (typeof StoryAudio?.QueueMessageNotification === "function") {
            StoryAudio.QueueMessageNotification({
                username: Message?.username,
                accountUsername: CurrentProfile?.username || "",
                messageId: Message?.id || "",
                sentAt: Message?.sentAt,
                text: Message?.text
            });
        } else {
            StoryAudio?.PlaySound?.("message", {
                username: Message?.username,
                accountUsername: CurrentProfile?.username || ""
            });
        }
        AppendChat(Message);
    });

    Socket.on("room:chatError", Payload => {
        ShowRoomStatus(Payload?.error || "Chat message was blocked.", false);
    });

    Socket.on("game:started", Payload => {
        if (StartingRoom) return;
        StoryAudio?.PlaySound?.("ready");
        GoStage(Payload.stageId, Payload.code);
    });
}

function FriendlyConnectionError(Error) {
    const Message = String(Error?.message || Error || "");
    if (Message === "AUTH_REQUIRED") return "Your sign-in expired. Sign in again.";
    if (Message === "DATABASE_UNAVAILABLE") return "The account database is temporarily unavailable.";
    if (Message.includes("timeout") || Message.includes("did not connect")) return "The multiplayer server is taking too long to respond. Try again.";
    if (Message.includes("load the multiplayer client")) return "The multiplayer client could not load. Refresh and try again.";
    return Message || "Could not connect to multiplayer.";
}

function ResultError(Result, Fallback) {
    return Result?.error || Fallback;
}

function EmitWithAck(EventName, Payload, TimeoutMilliseconds = 12000) {
    return new Promise((Resolve, Reject) => {
        if (!MultiplayerSocket?.connected) {
            Reject(new Error("Multiplayer is not connected."));
            return;
        }

        MultiplayerSocket.timeout(TimeoutMilliseconds).emit(EventName, Payload, (Error, Result) => {
            if (Error) {
                Reject(new Error("The multiplayer server did not answer in time."));
                return;
            }
            Resolve(Result);
        });
    });
}

async function CreateRoom() {
    const Button = ById("CreateRoomButton");
    if (!Button) return;

    Button.disabled = true;
    Button.textContent = "Creating...";
    StoryAudio?.PlaySound?.("click");
    ShowLobbyStatus("Creating your room...", null);

    try {
        await EnsureMultiplayerReady();
        const CreateResult = await CreateRoomWithTrustPass();
        if (!CreateResult?.ok || !CreateResult.code) {
            throw new Error(CreateResult?.error || "Could not create the game.");
        }

        const JoinResult = await EmitWithAck("room:join", {
            code: CreateResult.code,
            trustPass: ReadRoomTrustPass()?.token || ""
        });
        if (!JoinResult?.ok) {
            if (JoinResult?.code === "SECURITY_CHECK_REQUIRED") {
                ClearRoomTrustPass();
                const TrustPass = await EnsureRoomTrustPass(true);
                const RetryJoin = await EmitWithAck("room:join", { code: CreateResult.code, trustPass: TrustPass });
                if (!RetryJoin?.ok) throw new Error(ResultError(RetryJoin, "The room was created but could not be opened."));
                MultiplayerState = RetryJoin.state;
            } else {
                throw new Error(ResultError(JoinResult, "The room was created but could not be opened."));
            }
        } else {
            MultiplayerState = JoinResult.state;
        }

        LocalReady = false;
        HideLobbyStatus();
        RenderRoom();
    } catch (Error) {
        ShowLobbyStatus(FriendlyConnectionError(Error), false);
    } finally {
        ClearRoomTurnstileRequest();
        CloseRoomSecurityOverlay();
        Button.disabled = false;
        Button.textContent = "Create Game";
    }
}

async function JoinRoom() {
    const Input = ById("JoinCodeInput");
    const Code = String(Input?.value || "").trim().toUpperCase();

    if (Code.length !== 6) {
        ShowLobbyStatus("Enter the full six-character game code.", false);
        return;
    }

    const Button = ById("JoinRoomButton");
    if (!Button) return;

    Button.disabled = true;
    Button.textContent = "Joining...";
    ShowLobbyStatus("Connecting to the room...", null);

    try {
        await EnsureMultiplayerReady();
        const Result = await JoinRoomWithTrustPass(Code);
        if (!Result?.ok) throw new Error(ResultError(Result, "Could not join the game."));

        StoryAudio?.PlaySound?.("join");
        MultiplayerState = Result.state;
        LocalReady = false;
        HideLobbyStatus();
        RenderRoom();
    } catch (Error) {
        ShowLobbyStatus(FriendlyConnectionError(Error), false);
    } finally {
        ClearRoomTurnstileRequest();
        CloseRoomSecurityOverlay();
        Button.disabled = false;
        Button.textContent = "Join";
    }
}

let LeavingRoom = false;

async function LeaveRoom() {
    if (LeavingRoom) return;
    LeavingRoom = true;

    const Button = ById("LeaveButton");
    const DestroyingRoom = Button?.dataset.destroyRoom === "1";
    if (Button) {
        Button.disabled = true;
        Button.textContent = DestroyingRoom ? "Destroying..." : "Leaving...";
    }

    try {
        if (MultiplayerSocket?.connected && MultiplayerState?.code) {
            const Result = await EmitWithAck("room:leave", {});
            if (!Result?.ok) throw new Error(ResultError(Result, "Could not leave the room."));
        }
    } catch (Error) {
        MultiplayerSocket?.disconnect();
        MultiplayerSocket = null;
        MultiplayerReadyPromise = null;
        ShowLobbyStatus(FriendlyConnectionError(Error), false);
    } finally {
        MultiplayerState = null;
        LocalReady = false;
        StartingRoom = false;
        ById("ActiveRoom")?.classList.add("Hidden");
        ById("RoomActions")?.classList.remove("Hidden");
        SetMultiplayerSetupBackVisible(true);
        HideRoomStatus();

        if (Button) {
            Button.disabled = false;
            Button.dataset.destroyRoom = "0";
            Button.textContent = "Leave Room";
        }

        LeavingRoom = false;
    }
}

function ToggleReady() {
    if (!MultiplayerSocket?.connected) {
        ShowRoomStatus("Multiplayer is reconnecting.", false);
        return;
    }

    LocalReady = !LocalReady;
    StoryAudio?.PlaySound?.("ready");
    MultiplayerSocket.emit("room:ready", { ready: LocalReady });
    SetText("ReadyButton", LocalReady ? "Not Ready" : "Ready");
}

async function StartRoom() {
    if (StartingRoom) return;

    if ((MultiplayerState?.players?.length || 0) < 2) {
        ShowPlayerRequiredNotice();
        return;
    }

    const Button = ById("StartButton");
    if (!Button) return;

    StartingRoom = true;
    Button.disabled = true;
    Button.textContent = "Starting...";
    StoryAudio?.PlaySound?.("ready");
    ShowRoomStatus("Starting the story...", true);

    try {
        await EnsureMultiplayerReady();
        const Result = await EmitWithAck("room:start", {});
        if (!Result?.ok) throw new Error(ResultError(Result, "Could not start the game."));

        const StageId = Result.stageId || MultiplayerState?.stageId;
        const RoomCode = MultiplayerState?.code || "";
        if (!StageId) throw new Error("The server started the room without a stage.");

        GoStage(StageId, RoomCode);
    } catch (Error) {
        StartingRoom = false;
        Button.disabled = false;
        Button.textContent = "Start Story";
        ShowRoomStatus(FriendlyConnectionError(Error), false);
    }
}

async function CopyCode() {
    if (!MultiplayerState?.code) return;
    StoryAudio?.PlaySound?.("click");

    try {
        await navigator.clipboard.writeText(MultiplayerState.code);
        ShowRoomStatus("Game code copied.", true);
    } catch {
        ShowRoomStatus(`Game code: ${MultiplayerState.code}`, true);
    }
}

function SendChat(Event) {
    Event.preventDefault();

    const Input = ById("ChatInput");
    const Text = String(Input?.value || "").trim();
    if (!Text || !MultiplayerSocket?.connected) return;

    if (Text.length > CHAT_MAX_LENGTH) {
        ShowRoomStatus(`Messages are limited to ${CHAT_MAX_LENGTH} characters.`, false);
        return;
    }

    MultiplayerSocket.emit("room:chat", { text: Text });
    Input.value = "";
}

function ToggleLobbyChat() {
    const Panel = ById("LobbyChatPanel");
    const Button = ById("ToggleLobbyChatButton");
    if (!Panel || !Button) return;

    const Collapsed = Panel.classList.toggle("IsCollapsed");
    Button.setAttribute("aria-expanded", String(!Collapsed));
    Button.setAttribute("aria-label", Collapsed ? "Show chat" : "Hide chat");
}

function GetMultiplayerChatMessageKey(Message) {
    const Id = String(Message?.id || "").trim();
    if (Id) return "id:" + Id;
    const Username = String(Message?.username || "Player");
    const SentAt = String(Message?.sentAt || Message?.createdAt || Message?.timestamp || "");
    const Text = String(Message?.text || "");
    return "fallback:" + [Username, SentAt, Text].join("\u001f");
}

function RenderRoomPlayers(Players, HostUsername) {
    const PlayerList = ById("PlayerList");
    if (!PlayerList) return;
    const ExistingRows = new Map(
        Array.from(PlayerList.children)
            .filter(Row => Row.dataset.playerUsername)
            .map(Row => [Row.dataset.playerUsername, Row])
    );
    Players.forEach((Player, Index) => {
        const Username = String(Player?.username || "Player");
        let Row = ExistingRows.get(Username);
        if (!Row) {
            Row = document.createElement("div");
            Row.className = "PlayerRow";
            Row.dataset.playerUsername = Username;
            const Name = document.createElement("span");
            Name.className = "PlayerName";
            const Status = document.createElement("span");
            Status.className = "PlayerStatus";
            Row.append(Name, Status);
        } else {
            ExistingRows.delete(Username);
        }
        const Name = Row.querySelector(".PlayerName");
        const Status = Row.querySelector(".PlayerStatus");
        const DisplayName = Username + (Username === HostUsername ? " · HOST" : "");
        const Ready = Boolean(Player?.ready);
        if (Name && Name.textContent !== DisplayName) Name.textContent = DisplayName;
        if (Status) {
            const StatusText = Ready ? "READY" : "NOT READY";
            const StatusClass = Ready ? "PlayerStatus Ready" : "PlayerStatus";
            if (Status.textContent !== StatusText) Status.textContent = StatusText;
            if (Status.className !== StatusClass) Status.className = StatusClass;
        }
        const CurrentAtIndex = PlayerList.children[Index] || null;
        if (CurrentAtIndex !== Row) PlayerList.insertBefore(Row, CurrentAtIndex);
    });
    for (const Row of ExistingRows.values()) Row.remove();
}

function SyncRoomChatMessages(Messages) {
    const Container = ById("ChatMessages");
    if (!Container) return;
    const WasAtBottom = Container.scrollHeight - Container.scrollTop - Container.clientHeight <= 28;
    const Existing = new Map(
        Array.from(Container.children)
            .filter(Element => Element.dataset.storyChatKey)
            .map(Element => [Element.dataset.storyChatKey, Element])
    );
    const History = Array.isArray(Messages) ? Messages.slice(-CHAT_HISTORY_LIMIT) : [];
    const KeptKeys = new Set();
    let Reference = Container.firstElementChild;
    for (const Message of History) {
        const Key = GetMultiplayerChatMessageKey(Message);
        if (!Key || KeptKeys.has(Key)) continue;
        KeptKeys.add(Key);
        let Element = Existing.get(Key);
        if (Element) Existing.delete(Key);
        else Element = AppendChat(Message, false);
        if (Element && Element !== Reference) Container.insertBefore(Element, Reference);
        if (Element) Reference = Element.nextElementSibling;
    }
    for (const Element of Existing.values()) Element.remove();
    if (WasAtBottom || Container.scrollHeight <= Container.clientHeight) {
        Container.scrollTop = Container.scrollHeight;
    }
}

function RenderRoom() {
    if (!MultiplayerState || !CurrentProfile) return;
    const RoomCode = String(MultiplayerState.code || "");
    if (RoomCode !== MultiplayerRenderedRoomCode) {
        MultiplayerRenderedRoomCode = RoomCode;
        ById("PlayerList")?.replaceChildren();
        ById("ChatMessages")?.replaceChildren();
        ById("LobbyLives")?.replaceChildren();
    }
    SetMultiplayerSetupBackVisible(false);
    ById("RoomActions")?.classList.add("Hidden");
    ById("ActiveRoom")?.classList.remove("Hidden");
    SetText("RoomCodeValue", RoomCode || "------");
    RenderLives(MultiplayerState.lives, MultiplayerState.maxLives);
    const Players = Array.isArray(MultiplayerState.players) ? MultiplayerState.players : [];
    const MaxPlayers = Number(MultiplayerState.maxPlayers || 5);
    SetText("PlayerCount", `${Players.length} / ${MaxPlayers}`);
    const IsHost = MultiplayerState.hostUsername === CurrentProfile.username;
    const HasEnoughPlayers = Players.length >= 2;
    const DestroyRoomOnLeave = IsHost && Players.length === 1;
    const LeaveButton = ById("LeaveButton");
    if (LeaveButton && !LeavingRoom) {
        LeaveButton.dataset.destroyRoom = DestroyRoomOnLeave ? "1" : "0";
        const LeaveText = DestroyRoomOnLeave ? "Destroy Room" : "Leave Room";
        if (LeaveButton.textContent !== LeaveText) LeaveButton.textContent = LeaveText;
    }
    const StartButton = ById("StartButton");
    StartButton?.classList.toggle("Hidden", !IsHost);
    if (StartButton) {
        StartButton.disabled = !HasEnoughPlayers;
        StartButton.title = HasEnoughPlayers ? "" : "Invite at least one other player.";
    }
    const LocalPlayer = Players.find(Player => Player.username === CurrentProfile.username);
    LocalReady = Boolean(LocalPlayer?.ready);
    SetText("ReadyButton", LocalReady ? "Not Ready" : "Ready");
    RenderRoomPlayers(Players, MultiplayerState.hostUsername);
    SyncRoomChatMessages(MultiplayerState.messages || []);
}
function MaskChatForDisplayV19(Value) {
    const Filter = globalThis.StoryRewriteChatFilter;
    return Filter && typeof Filter.mask === "function"
        ? Filter.mask(Value)
        : String(Value ?? "");
}

function AppendChat(Message, Scroll = true) {
    const Container = ById("ChatMessages");
    if (!Container) return null;
    const Key = GetMultiplayerChatMessageKey(Message);
    const Existing = Array.from(Container.children).find(
        Element => Element.dataset.storyChatKey === Key
    );
    if (Existing) return Existing;
    const Element = document.createElement("div");
    Element.className = "ChatMessage";
    Element.dataset.storyChatKey = Key;
    if (Message?.id) Element.dataset.messageId = String(Message.id);
    const Name = document.createElement("strong");
    Name.textContent = `${Message?.username || "Player"}: `;
    Element.appendChild(Name);
    Element.style.whiteSpace = "pre-wrap";
    Element.appendChild(document.createTextNode(MaskChatForDisplayV19(Message?.text || "")));
    Container.appendChild(Element);
    while (Container.childElementCount > CHAT_HISTORY_LIMIT) Container.firstElementChild?.remove();
    if (Scroll) Container.scrollTop = Container.scrollHeight;
    return Element;
}
function RenderLives(Lives, Max) {
    EnsureStoryLifeHeartVisuals();
    const Container = ById("LobbyLives");
    if (!Container) return;
    const SafeMax = Math.max(0, Number(Max || 3));
    const SafeLives = Math.max(0, Number(Lives || 0));
    const HeartPath = "M12 20.7 3.5 12.8C.9 10.4 1.1 6.5 3.9 4.5c2.45-1.77 5.73-1.32 8.1.86 2.37-2.18 5.65-2.63 8.1-.86 2.8 2 3 5.9.4 8.3L12 20.7Z";
    while (Container.children.length > SafeMax) Container.lastElementChild?.remove();
    for (let Index = 0; Index < SafeMax; Index += 1) {
        let Heart = Container.children[Index];
        if (!Heart) {
            Heart = document.createElement("span");
            Heart.setAttribute("aria-hidden", "true");
            Heart.innerHTML = `<svg viewBox="0 0 24 24" focusable="false" aria-hidden="true"><path d="${HeartPath}"></path></svg>`;
            Container.appendChild(Heart);
        }
        const Active = Index < SafeLives;
        const ClassName = Active ? "LifeHeart StoryHeartActive" : "LifeHeart StoryHeartEmpty Empty";
        if (Heart.className !== ClassName) Heart.className = ClassName;
        const Color = Active ? "#ff1738" : "#6d625d";
        if (Heart.style.getPropertyValue("color") !== Color) Heart.style.setProperty("color", Color, "important");
        const Path = Heart.querySelector("path");
        if (Path && Path.style.fill !== Color) Path.style.fill = Color;
    }
}
function ShowLobbyStatus(Text, Good) {
    const Status = ById("LobbyStatus");
    if (!Status) return;
    Status.className = Good === null ? "StatusText" : `StatusText ${Good ? "Good" : "Bad"}`;
    Status.textContent = Text;
}

function HideLobbyStatus() {
    const Status = ById("LobbyStatus");
    if (!Status) return;
    Status.className = "StatusText Hidden";
    Status.textContent = "";
}

function ClearRoomNoticeTimers() {
    clearTimeout(RoomNoticeFadeTimer);
    clearTimeout(RoomNoticeHideTimer);
    RoomNoticeFadeTimer = 0;
    RoomNoticeHideTimer = 0;
}

function ShowPlayerRequiredNotice() {
    const Status = ById("RoomStatus") || ById("LobbyStatus");
    if (!Status) return;

    ClearRoomNoticeTimers();
    Status.className = "StatusText PlayerRequiredNotice";
    Status.innerHTML = `<span class="PlayerRequiredIcon" aria-hidden="true">
        <svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3"></circle><path d="M3.8 19c.5-4 2.2-6 5.2-6s4.7 2 5.2 6"></path><circle cx="17.2" cy="9" r="2.2"></circle><path d="M15.2 14.2c.7-.5 1.5-.7 2.3-.7 2.1 0 3.3 1.5 3.7 4.5"></path></svg>
    </span><span><strong>Another player is required</strong><small>Share the room code and wait for one teammate before starting.</small></span>`;

    RoomNoticeFadeTimer = setTimeout(() => {
        Status.classList.add("IsFading");
        RoomNoticeHideTimer = setTimeout(() => HideRoomStatus(), 280);
    }, 3200);
}

function ShowRoomStatus(Text, Good) {
    const Status = ById("RoomStatus") || ById("LobbyStatus");
    if (!Status) return;
    ClearRoomNoticeTimers();
    Status.className = `StatusText ${Good ? "Good" : "Bad"}`;
    Status.textContent = Text;
}

function HideRoomStatus() {
    const Status = ById("RoomStatus");
    if (!Status) return;
    ClearRoomNoticeTimers();
    Status.className = "StatusText Hidden";
    Status.textContent = "";
}