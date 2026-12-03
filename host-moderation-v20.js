let ModerationV20Socket = null;
let ModerationV20SelectedUser = "";
let ModerationV20SoundTimes = new Map();

const ModerationDurations = [
    ["1 minute", 60000],
    ["5 minutes", 300000],
    ["10 minutes", 600000],
    ["30 minutes", 1800000],
    ["1 hour", 3600000],
    ["6 hours", 21600000],
    ["1 day", 86400000],
    ["7 days", 604800000]
];

function ModerationV20Escape(Value) {
    return String(Value || "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;");
}

function ModerationV20DurationLabel(Until) {
    if (Until === Infinity) return "Permanent";
    const Remaining = Math.max(0, Number(Until || 0) - Date.now());
    if (!Remaining) return "None";
    const Minutes = Math.ceil(Remaining / 60000);
    if (Minutes < 60) return `${Minutes}m remaining`;
    const Hours = Math.ceil(Minutes / 60);
    if (Hours < 24) return `${Hours}h remaining`;
    return `${Math.ceil(Hours / 24)}d remaining`;
}

function EnsureModerationV20Styles() {
    if (document.getElementById("ModerationV20Styles")) return;
    const Style = document.createElement("style");
    Style.id = "ModerationV20Styles";
    Style.textContent = `
.ModerationV20Button { min-height:36px; padding:8px 12px; border:1px solid #715033; border-radius:9px; color:#f7e7cb; background:var(--story-gradient-token-094); font:800 .6875rem/1.1 system-ui,sans-serif; cursor:pointer; }
.ModerationV20Button:hover { border-color:#a87547; }
.ModerationV20Backdrop { position:fixed; inset:0; z-index:100000; display:grid; place-items:center; padding:18px; background:rgba(11,6,4,.76); backdrop-filter:blur(7px); }
.ModerationV20Backdrop.Hidden { display:none; }
.ModerationV20Card { box-sizing:border-box; width:min(560px,calc(100vw - 36px)); max-height:min(80vh,640px); overflow:auto; padding:20px; border:1px solid rgba(226,177,107,.34); border-radius:18px; color:#f4e7cf; background:var(--story-gradient-token-096); box-shadow:0 30px 90px rgba(0,0,0,.58),inset 0 1px rgba(255,236,202,.07); font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; }
.ModerationV20Top { display:flex; align-items:flex-start; justify-content:space-between; gap:16px; margin-bottom:4px; padding-bottom:14px; border-bottom:1px solid rgba(211,160,93,.18); }
.ModerationV20Top h2 { margin:3px 0 0; color:#f7e3c2; font:700 1.5rem/1.12 Georgia,"Times New Roman",serif; }
.ModerationV20Close { flex:0 0 36px; width:36px; height:36px; border:1px solid rgba(211,160,93,.26); border-radius:9px; color:#d9c4a3; background:rgba(20,11,7,.55); font:400 1.5rem/1 system-ui,sans-serif; cursor:pointer; }
.ModerationV20Close:hover { border-color:#a87547; color:#fff0d2; }
#ModerationV20Body { display:grid; gap:0; }
.ModerationV20Section { margin-top:12px; padding-top:14px; border-top:1px solid rgba(201,164,108,.18); }
.ModerationV20Section:first-child { margin-top:0; padding-top:14px; border-top:0; }
.ModerationV20Section h3 { margin:0 0 7px; color:#f0d7b0; font:700 1rem/1.2 Georgia,"Times New Roman",serif; }
.ModerationV20State { margin-bottom:10px; color:#cbb99d; font:600 .8125rem/1.5 system-ui,sans-serif; }
.ModerationV20Grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:10px; }
.ModerationV20Field { min-width:0; display:grid; gap:6px; margin:8px 0 10px; color:#d5be9c; font:800 .6875rem/1.2 system-ui,sans-serif; letter-spacing:.04em; }
.ModerationV20Field select,.ModerationV20Field input { box-sizing:border-box; width:100%; min-height:42px; padding:9px 11px; border:1px solid rgba(201,164,108,.35); border-radius:9px; outline:none; color:#f4e7cf; background:#120e0b; font:600 .875rem/1.2 system-ui,sans-serif; letter-spacing:normal; }
.ModerationV20Field select:focus,.ModerationV20Field input:focus { border-color:#d7a35a; box-shadow:0 0 0 3px rgba(215,163,90,.14); }
.ModerationV20Actions { display:flex; flex-wrap:wrap; gap:8px; }
.ModerationV20Primary,.ModerationV20Danger,.ModerationV20Secondary { min-height:40px; padding:9px 13px; border-radius:9px; font:800 .75rem/1.1 system-ui,sans-serif; cursor:pointer; }
.ModerationV20Primary { border:1px solid #715033; color:#f7e7cb; background:var(--story-gradient-token-094); }
.ModerationV20Secondary { border:1px solid #65523e; color:#ead7bb; background:#2b241e; }
.ModerationV20Danger { border:1px solid rgba(190,83,66,.55); color:#ffd8cf; background:var(--story-gradient-token-095); }
.ModerationV20Primary:hover,.ModerationV20Secondary:hover,.ModerationV20Danger:hover { border-color:#c08a4d; }
.ModerationV20Notice { position:fixed; right:18px; bottom:18px; z-index:100001; box-sizing:border-box; width:min(440px,calc(100vw - 36px)); padding:14px 16px; border:1px solid rgba(199,153,91,.55); border-radius:12px; color:#f5e5cd; background:#241a14; box-shadow:0 16px 50px rgba(0,0,0,.45); animation:ModerationV20In .18s ease-out; font:600 .8125rem/1.45 system-ui,sans-serif; }
.ModerationV20Notice strong { display:block; margin-bottom:4px; color:#f7e3c2; }
.ModerationV20Notice.Error { border-color:#9b4740; }
.ModerationV20KickDetails { margin:12px 0 0; padding-left:20px; color:#d8c6aa; }
@keyframes ModerationV20In { from { opacity:0; transform:translateY(10px); } to { opacity:1; transform:none; } }
@media(max-width:600px) { .ModerationV20Grid { grid-template-columns:1fr; } .ModerationV20Card { padding:16px; } .ModerationV20Backdrop { padding:10px; } }
`;
    document.head.appendChild(Style);
}

function EnsureModerationV20Modal() {
    EnsureModerationV20Styles();
    let Backdrop = document.getElementById("ModerationV20Backdrop");
    if (Backdrop) return Backdrop;
    Backdrop = document.createElement("div");
    Backdrop.id = "ModerationV20Backdrop";
    Backdrop.className = "ModerationV20Backdrop Hidden";
    Backdrop.innerHTML = `
        <div class="ModerationV20Card" role="dialog" aria-modal="true" aria-labelledby="ModerationV20Title">
            <div class="ModerationV20Top"><div><div class="Kicker">Host moderation</div><h2 id="ModerationV20Title">Player</h2></div><button class="ModerationV20Close" id="ModerationV20Close" type="button">×</button></div>
            <div id="ModerationV20Body"></div>
        </div>`;
    document.body.appendChild(Backdrop);
    document.getElementById("ModerationV20Close")?.addEventListener("click", CloseModerationV20);
    Backdrop.addEventListener("click", Event => {
        if (Event.target === Backdrop) CloseModerationV20();
    });
    return Backdrop;
}

function GetModerationV20Player(Username) {
    return MultiplayerState?.players?.find?.(Player => Player.username === Username) || null;
}

function OpenModerationV20(Username) {
    const Player = GetModerationV20Player(Username);
    if (!Player || !IsLocalHost?.()) return;
    ModerationV20SelectedUser = Username;
    const Backdrop = EnsureModerationV20Modal();
    const Moderation = Player.moderation || {};
    document.getElementById("ModerationV20Title").textContent = Username;
    const Body = document.getElementById("ModerationV20Body");
    Body.innerHTML = `
        <div class="ModerationV20Section">
            <h3>Chat timeout</h3>
            <div class="ModerationV20State">${Moderation.chatTimedOut ? `<strong>Active:</strong> ${ModerationV20Escape(ModerationV20DurationLabel(Moderation.chatTimeoutUntil))}<br><strong>Issued by:</strong> ${ModerationV20Escape(Moderation.chatTimeoutIssuedBy || "host")}<br><strong>Reason:</strong> ${ModerationV20Escape(Moderation.chatTimeoutReason || "Chat timeout")}` : "This player can currently use chat."}</div>
            <div class="ModerationV20Grid"><label class="ModerationV20Field"><span>Time</span><select id="ModerationV20ChatDuration">${ModerationDurations.map(([Label, Value]) => `<option value="${Value}"${Value === 600000 ? " selected" : ""}>${Label}</option>`).join("")}</select></label><label class="ModerationV20Field"><span>Reason</span><input id="ModerationV20ChatReason" maxlength="180" value="Repeated abusive behavior" autocomplete="off"></label></div>
            <div class="ModerationV20Actions"><button class="ModerationV20Primary" id="ModerationV20ChatTimeout" type="button">Timeout Chat</button>${Moderation.chatTimedOut ? '<button class="ModerationV20Secondary" id="ModerationV20ChatUntimeout" type="button">Remove Timeout</button>' : ""}</div>
        </div>
        <div class="ModerationV20Section">
            <h3>Joining games you host</h3>
            <div class="ModerationV20State">${Moderation.gameBanned ? `<strong>Banned from your hosted games.</strong><br>${ModerationV20Escape(Moderation.gameReason || "Host ban")}` : Moderation.gameTimedOut ? `<strong>Timed out:</strong> ${ModerationV20Escape(ModerationV20DurationLabel(Moderation.gameTimeoutUntil))}<br>${ModerationV20Escape(Moderation.gameReason || "Game timeout")}` : "This player can currently join games you host."}</div>
            <div class="ModerationV20Grid"><label class="ModerationV20Field"><span>Time</span><select id="ModerationV20GameDuration">${ModerationDurations.map(([Label, Value]) => `<option value="${Value}"${Value === 3600000 ? " selected" : ""}>${Label}</option>`).join("")}</select></label><label class="ModerationV20Field"><span>Reason</span><input id="ModerationV20GameReason" maxlength="180" value="Repeated disruptive behavior" autocomplete="off"></label></div>
            <div class="ModerationV20Actions"><button class="ModerationV20Primary" id="ModerationV20GameTimeout" type="button">Timeout From My Games</button>${Moderation.gameTimedOut ? '<button class="ModerationV20Secondary" id="ModerationV20GameUntimeout" type="button">Remove Game Timeout</button>' : ""}${Moderation.gameBanned ? '<button class="ModerationV20Secondary" id="ModerationV20GameUnban" type="button">Unban</button>' : '<button class="ModerationV20Danger" id="ModerationV20GameBan" type="button">Ban From My Games</button>'}</div>
        </div>
`;
    Backdrop.classList.remove("Hidden");
    document.getElementById("ModerationV20ChatTimeout")?.addEventListener("click", () => ApplyModerationV20("host:chatTimeout", Number(document.getElementById("ModerationV20ChatDuration")?.value), document.getElementById("ModerationV20ChatReason")?.value));
    document.getElementById("ModerationV20ChatUntimeout")?.addEventListener("click", () => ApplyModerationV20("host:chatUntimeout"));
    document.getElementById("ModerationV20GameTimeout")?.addEventListener("click", () => ApplyModerationV20("host:gameTimeout", Number(document.getElementById("ModerationV20GameDuration")?.value), document.getElementById("ModerationV20GameReason")?.value));
    document.getElementById("ModerationV20GameUntimeout")?.addEventListener("click", () => ApplyModerationV20("host:gameUntimeout"));
    document.getElementById("ModerationV20GameBan")?.addEventListener("click", () => ApplyModerationV20("host:gameBan", 0, document.getElementById("ModerationV20GameReason")?.value));
    document.getElementById("ModerationV20GameUnban")?.addEventListener("click", () => ApplyModerationV20("host:gameUnban"));
}

function CloseModerationV20() {
    document.getElementById("ModerationV20Backdrop")?.classList.add("Hidden");
    ModerationV20SelectedUser = "";
}

async function ApplyModerationV20(EventName, DurationMs = 0, Reason = "") {
    if (!ModerationV20SelectedUser) return;
    const Result = await HostEmit(EventName, { username: ModerationV20SelectedUser, durationMs: DurationMs, reason: String(Reason || "").trim() });
    if (!Result?.ok) {
        ShowModerationV20Notice("Could not apply moderation", Result?.error || "The server rejected that action.", true);
        return;
    }
    ShowModerationV20Notice("Moderation updated", `${ModerationV20SelectedUser}'s moderation settings were changed.`);
    setTimeout(() => {
        if (ModerationV20SelectedUser) OpenModerationV20(ModerationV20SelectedUser);
    }, 120);
}

function DecorateModerationV20Rows() {
    if (typeof IsLocalHost !== "function" || !IsLocalHost()) return;
    for (const Row of document.querySelectorAll(".HostPlayerRow")) {
        if (Row.querySelector(".ModerationV20Button")) continue;
        const Existing = Row.querySelector("[data-host-kick],[data-host-mute]");
        const Username = Existing?.dataset?.hostKick || Existing?.dataset?.hostMute || "";
        if (!Username) continue;
        const Actions = Row.querySelector(".HostMiniActions") || Row;
        const Button = document.createElement("button");
        Button.className = "ModerationV20Button";
        Button.type = "button";
        Button.textContent = "Moderate";
        Button.addEventListener("click", () => OpenModerationV20(Username));
        Actions.prepend(Button);
    }
}

function ShowModerationV20Notice(Title, Message, Error = false, Details = []) {
    EnsureModerationV20Styles();
    const Notice = document.createElement("div");
    Notice.className = `ModerationV20Notice${Error ? " Error" : ""}`;
    Notice.innerHTML = `<strong>${ModerationV20Escape(Title)}</strong><div>${ModerationV20Escape(Message)}</div>${Details.length ? `<ul class="ModerationV20KickDetails">${Details.map(Item => `<li>${ModerationV20Escape(Item)}</li>`).join("")}</ul>` : ""}`;
    document.body.appendChild(Notice);
    setTimeout(() => Notice.remove(), 9000);
}

function BindModerationV20Socket(Socket) {
    if (!Socket || Socket === ModerationV20Socket) return;
    ModerationV20Socket = Socket;
    Socket.on("room:moderationResult", Payload => {
        const Strikes = Number(Payload?.strikes || 0);
        if (Payload?.kicked) return;
        if (Payload?.timedOut) {
            ShowModerationV20Notice(
                "Chat banned by game",
                Payload?.reason || "Three confirmed abuse warnings were reached.",
                true,
                [`Warnings: ${Strikes}/3`, "The host can remove this timeout early."]
            );
        }
    });
    Socket.on("room:chatTimeoutState", Payload => {
        const IssuedBy = String(Payload?.issuedBy || "");
        const Automatic = IssuedBy.toLowerCase() === "automatic moderation";
        const Title = Payload?.active
            ? (Automatic ? "Chat banned by game" : "Chat banned by host")
            : "Chat restored";

        ShowModerationV20Notice(
            Title,
            Payload?.reason || (Payload?.active ? "You cannot use room chat right now." : "You can use room chat again."),
            Boolean(Payload?.active)
        );
    });
    Socket.on("room:gameRestrictionState", Payload => {
        ShowModerationV20Notice(Payload?.active ? "Host game restriction" : "Game restriction removed", Payload?.reason || "Your host game restriction changed.", Boolean(Payload?.active));
    });
    Socket.on("room:kicked", Payload => {
        if (!Payload?.moderation) return;
        ShowModerationV20Notice(Payload?.title || "Removed from game", Payload?.reason || "You were removed by the host.", true, Array.isArray(Payload?.details) ? Payload.details : []);
    });
    Socket.on("room:state", () => requestAnimationFrame(DecorateModerationV20Rows));
}

function InstallModerationV20SoundGuard() {
    const Audio = window.StoryAudio;
    if (!Audio || typeof Audio.PlaySound !== "function" || Audio.PlaySound.__ModerationV20Guard) return;
    const BasePlaySound = Audio.PlaySound.bind(Audio);
    const Guarded = function(Name, ...Args) {
        const Key = String(Name || "sound");
        const Now = performance.now();
        const Last = ModerationV20SoundTimes.get(Key) || 0;
        const MinimumDelay = Key === "message" ? 160 : 120;
        if (Now - Last < MinimumDelay) return null;
        ModerationV20SoundTimes.set(Key, Now);
        return BasePlaySound(Name, ...Args);
    };
    Guarded.__ModerationV20Guard = true;
    Audio.PlaySound = Guarded;
}

const ModerationV20Observer = new MutationObserver(() => {
    DecorateModerationV20Rows();
    InstallModerationV20SoundGuard();
});

function StartModerationV20() {
    EnsureModerationV20Modal();
    InstallModerationV20SoundGuard();
    DecorateModerationV20Rows();
    ModerationV20Observer.observe(document.body, { childList: true, subtree: true });
    if (window.MultiplayerSocket) BindModerationV20Socket(window.MultiplayerSocket);
    const SocketWait = setInterval(() => {
        InstallModerationV20SoundGuard();
        if (window.MultiplayerSocket) BindModerationV20Socket(window.MultiplayerSocket);
    }, 500);
    setTimeout(() => clearInterval(SocketWait), 30000);
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", StartModerationV20, { once: true });
else StartModerationV20();
