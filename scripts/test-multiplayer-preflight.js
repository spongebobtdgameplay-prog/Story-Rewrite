"use strict";

const fs = require("fs");

const Read = Path => fs.readFileSync(Path, "utf8");
const GlobalModule = Read("global-module.js");
const Multiplayer = Read("multiplayer.js");
const MultiplayerHtml = Read("multiplayer.html");
const Dialog = Read("dialog.js");
const GameEnhancements = Read("game-enhancements.js");
const ThinkRuntime = Read("server-think-runtime.js");
const BackendPatch = Read("server-v29.js");
const BackendSource = Read("server-v8.js");
const BackendPatchV19 = Read("server-v19.js");

function Assert(Condition, Message) {
    if (!Condition) throw new Error(Message);
}

Assert(
    GlobalModule.includes("function SerializeSurfaceLayer")
        && GlobalModule.includes("function BuildSurfaceImage")
        && GlobalModule.includes('return "linear-gradient("')
        && GlobalModule.includes('return "radial-gradient(circle farthest-corner at "')
        && GlobalModule.includes("Layers.reverse().join(", ")"),
    "Registered gradient surfaces must compile once to native CSS multi-layer gradients."
);

Assert(
    Dialog.includes("SentenceOptionNumber")
        && Dialog.includes("SentenceList.insertBefore(Button, CurrentAtIndex)")
        && !GameEnhancements.includes("WrappedRenderSentences")
        && !GameEnhancements.includes("WrappedRenderStageV12")
        && !GameEnhancements.includes("WrappedApplyRoomStateV12"),
    "The gameplay engine must reconcile sentence and submenu nodes directly; enhancement wrappers must not replace its high-frequency renderers."
);

Assert(
    GameEnhancements.includes("Choices.insertBefore(Button, CurrentAtIndex)")
        && !GameEnhancements.includes('Choices.innerHTML = ""'),
    "Branch submenu choices must be reconciled in place instead of being torn down during room updates."
);

Assert(
    GlobalModule.split("new MutationObserver").length - 1 === 1
        && !GlobalModule.includes("ResizeObserver")
        && !GlobalModule.includes("ApplyCssGradient")
        && !GlobalModule.includes("RenderCssGradient")
        && !GlobalModule.includes("toDataURL")
        && !GlobalModule.includes('createElement("canvas")')
        && GlobalModule.includes("function RepairGradients()")
        && GlobalModule.includes("function HandleGradientMutations(Records)")
        && GlobalModule.includes('rasterizedElements: () => 0'),
    "GlobalModule must use one observer and one native CSS repair path, with no canvas/PNG conversion or interaction-triggered background replacement."
);

Assert(
    !MultiplayerHtml.includes("/api/think/overview"),
    "The multiplayer document must not probe the private Think overview endpoint."
);
Assert(
    Multiplayer.includes("CachedProfile?.thinkAccess === true")
        && Multiplayer.includes("Boolean(GetAuthToken())")
        && Multiplayer.includes("SyncThinkConsoleButton(CurrentProfile)"),
    "The Think button must use the local auth marker and server-derived profile permission."
);
Assert(
    Multiplayer.includes("const ProfileResult = await RequireAccount();")
        && Multiplayer.indexOf("const ProfileResult = await RequireAccount();", Multiplayer.indexOf("async function InitializeMultiplayer"))
            < Multiplayer.indexOf("await Promise.all([EnsureBackendVersion(), LoadSocketClient()])", Multiplayer.indexOf("async function InitializeMultiplayer")),
    "Multiplayer must check local auth and confirm the cookie session before loading network dependencies."
);
Assert(
    ThinkRuntime.includes("async function hasAccess(Username)")
        && ThinkRuntime.includes("return Boolean(Staff && canRead(Staff.role))"),
    "The Think permission hint must come from the server-side staff table."
);
Assert(
    BackendPatch.includes("Profile.thinkAccess = await GetThinkRuntime().hasAccess(Account.username)")
        && BackendPatch.includes("const BackendVersion = 74;"),
    "The /api/me server patch must attach the permission hint and advance the backend version."
);
Assert(
    BackendSource.includes('if (RequestPath === "/api/me" && Request.method === "GET")'),
    "The backend profile route must remain present."
);
Assert(
    Multiplayer.includes('MultiplayerSocket.emit("room:chat", { text: Text })')
        && BackendSource.includes('Socket.on("room:chat", Payload => {')
        && BackendSource.includes('Io.to(Room.code).emit("room:chat", Message);')
        && BackendPatchV19.includes('Socket.on("room:chat", async Payload => {'),
    "Group chat must send over the Socket.IO room:chat event and keep the server handler."
);

console.log("Native gradient engine, Think authorization preflight, and chat transport checks passed.");
