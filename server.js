const { Server: SocketServer } = require("socket.io");

const ActiveDeviceSessions = new Map();
const ActiveAccountSessions = new Map();
const OriginalServerOn = SocketServer.prototype.on;

function NormalizeSessionValue(Value, MaximumLength = 160) {
    return String(Value || "").trim().slice(0, MaximumLength);
}

function GetConnectedSession(MapValue) {
    return MapValue?.socket?.connected ? MapValue : null;
}

function ReleaseSession(Session) {
    if (!Session) return;

    if (Session.deviceSignature) {
        const DeviceSession = ActiveDeviceSessions.get(Session.deviceSignature);
        if (DeviceSession?.socket?.id === Session.socket.id) {
            ActiveDeviceSessions.delete(Session.deviceSignature);
        }
    }

    const AccountSession = ActiveAccountSessions.get(Session.accountKey);
    if (AccountSession?.socket?.id === Session.socket.id) {
        ActiveAccountSessions.delete(Session.accountKey);
    }
}

function BuildSession(Socket) {
    const Username = NormalizeSessionValue(Socket.data?.username, 32);
    return {
        socket: Socket,
        username: Username,
        accountKey: Username.toLowerCase(),
        deviceSignature: NormalizeSessionValue(Socket.handshake.auth?.deviceSignature, 128),
        tabId: NormalizeSessionValue(Socket.handshake.auth?.tabId, 128),
        joinedAt: Date.now()
    };
}

function FindSessionConflict(Session) {
    const AccountSession = GetConnectedSession(ActiveAccountSessions.get(Session.accountKey));
    const DeviceSession = Session.deviceSignature
        ? GetConnectedSession(ActiveDeviceSessions.get(Session.deviceSignature))
        : null;

    for (const ExistingSession of [AccountSession, DeviceSession]) {
        if (!ExistingSession || ExistingSession.socket.id === Session.socket.id) continue;

        // A navigation can briefly leave the previous socket connected while the
        // same browser tab opens the next page. Reuse that tab session instead
        // of blocking the new connection as a second active session.
        if (
            ExistingSession.tabId
            && Session.tabId
            && ExistingSession.tabId === Session.tabId
        ) {
            continue;
        }

        return ExistingSession;
    }

    return null;
}

function RegisterSession(Session) {
    ActiveAccountSessions.set(Session.accountKey, Session);
    if (Session.deviceSignature) ActiveDeviceSessions.set(Session.deviceSignature, Session);
}

function BuildConflictResult(Session, ExistingSession) {
    return {
        ok: false,
        error: "Other Session found",
        code: "OTHER_SESSION_FOUND",
        data: {
            code: "OTHER_SESSION_FOUND",
            username: ExistingSession.username,
            sameAccount: ExistingSession.accountKey === Session.accountKey,
            sameDevice: Boolean(
                Session.deviceSignature
                && ExistingSession.deviceSignature === Session.deviceSignature
            )
        }
    };
}

function InstallRoomSessionGuard(Socket) {
    const OriginalSocketOn = Socket.on.bind(Socket);
    let CurrentSession = null;

    const ClearCurrentSession = () => {
        ReleaseSession(CurrentSession);
        CurrentSession = null;
    };

    OriginalSocketOn("disconnect", ClearCurrentSession);
    OriginalSocketOn("session:end", (Payload, Reply = () => {}) => {
        ClearCurrentSession();
        try { Reply({ ok: true }); } catch {}
        Socket.disconnect(true);
    });

    Socket.on = function(EventName, Listener) {
        if (EventName === "room:join") {
            return OriginalSocketOn(EventName, (Payload, Reply = () => {}) => {
                const Session = BuildSession(Socket);
                const Conflict = FindSessionConflict(Session);

                if (Conflict) {
                    Reply(BuildConflictResult(Session, Conflict));
                    return;
                }

                const GuardedReply = Result => {
                    if (Result?.ok) {
                        ClearCurrentSession();
                        CurrentSession = Session;
                        RegisterSession(Session);
                    }
                    Reply(Result);
                };

                return Listener(Payload, GuardedReply);
            });
        }

        if (EventName === "room:leave") {
            return OriginalSocketOn(EventName, (Payload, Reply = () => {}) => {
                const GuardedReply = Result => {
                    ClearCurrentSession();
                    Reply(Result);
                };

                const Result = Listener(Payload, GuardedReply);
                if (Listener.length < 2) ClearCurrentSession();
                return Result;
            });
        }

        return OriginalSocketOn(EventName, Listener);
    };
}

SocketServer.prototype.on = function(EventName, Listener) {
    if (EventName === "connection") {
        return OriginalServerOn.call(this, EventName, Socket => {
            InstallRoomSessionGuard(Socket);
            return Listener(Socket);
        });
    }

    return OriginalServerOn.call(this, EventName, Listener);
};

require("./server-v34.js");

// Optional one-shot diagnostics. The browser runs in its own Node child process,
// so Chromium crashes or test timeouts cannot take down the multiplayer server.
if (String(process.env.LOCAL_CHROMIUM_TEST_ON_START || "") === "1") {
    const { spawn } = require("node:child_process");
    const TestScript = require("node:path").join(__dirname, "scripts", "local-chromium-smoke-test.js");

    setTimeout(() => {
        console.log("[LOCAL_CHROMIUM_SMOKE] launching isolated browser-test child process.");
        const Child = spawn(process.execPath, [TestScript], {
            cwd: __dirname,
            env: { ...process.env, LOCAL_CHROMIUM_TEST_CHILD: "1" },
            stdio: ["ignore", "inherit", "inherit"]
        });

        const HardStop = setTimeout(() => {
            console.error("[LOCAL_CHROMIUM_SMOKE] 180-second parent timeout; stopping test child.");
            Child.kill("SIGTERM");
        }, 180000);
        HardStop.unref?.();

        Child.once("error", ErrorValue => {
            clearTimeout(HardStop);
            console.error("[LOCAL_CHROMIUM_SMOKE] could not start child: " +
                String(ErrorValue?.message || ErrorValue).slice(0, 300));
        });
        Child.once("exit", (Code, Signal) => {
            clearTimeout(HardStop);
            console.log("[LOCAL_CHROMIUM_SMOKE] child finished: code=" +
                String(Code) + " signal=" + String(Signal || "none"));
        });
    }, 12000);
}
