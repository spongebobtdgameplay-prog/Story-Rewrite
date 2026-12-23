(() => {
    "use strict";

    // The server's HttpOnly cookie survives reloads. This module restores the
    // exact matching session/bearer pair into memory for API and socket use.
    let SessionCredential = "";
    let BearerCredential = "";
    let LastValidatedAt = 0;
    let RestorePromise = null;

    function HasCredentials() {
        return Boolean(SessionCredential && BearerCredential);
    }

    function Install(Credentials) {
        const Session = String(Credentials?.sessionToken || "");
        const Bearer = String(Credentials?.bearerToken || "");
        if (
            !/^srs_[A-Za-z0-9_-]{60,80}$/.test(Session) ||
            !/^srb_[A-Za-z0-9_-]{60,80}$/.test(Bearer)
        ) {
            Clear();
            return false;
        }
        SessionCredential = Session;
        BearerCredential = Bearer;
        LastValidatedAt = Date.now();
        return true;
    }

    function Clear() {
        SessionCredential = "";
        BearerCredential = "";
        LastValidatedAt = 0;
        RestorePromise = null;
    }

    function MarkValidated() {
        if (HasCredentials()) LastValidatedAt = Date.now();
    }

    function WasRecentlyValidated(WindowMs) {
        const Window = Math.max(0, Number(WindowMs) || 0);
        return HasCredentials() && LastValidatedAt > 0 && Date.now() - LastValidatedAt < Window;
    }

    async function AuthorizedFetch(Url, Options = {}) {
        const RequestOptions = { ...Options };
        const Headers = new window.Headers(RequestOptions.headers || {});
        Headers.delete("Authorization");
        Headers.delete("X-Story-Session");

        if (HasCredentials()) {
            Headers.set("Authorization", "Bearer " + BearerCredential);
            Headers.set("X-Story-Session", SessionCredential);
        }

        RequestOptions.credentials = "include";
        RequestOptions.headers = Headers;
        return window.fetch(Url, RequestOptions);
    }

    function SocketAuth() {
        if (!HasCredentials()) return null;
        return {
            sessionToken: SessionCredential,
            bearerToken: BearerCredential
        };
    }

    // Remove old browser-persisted credentials and cookie-session markers.
    // Account names and non-secret game preferences are not touched.
    try {
        for (const Key of [
            "StoryRewriteAuthToken",
            "StoryRewriteSessionToken",
            "srw_k9p4x2_r1",
            "StoryRewriteCookieSessionActiveV1",
            "StoryRewriteAuthValidatedAt"
        ]) {
            try { window.localStorage.removeItem(Key); } catch {}
            try { window.sessionStorage.removeItem(Key); } catch {}
        }
    } catch {}

    async function RestoreFromCookie() {
        const ConfiguredServer = String(window.STORY_REWRITE_SERVER_URL || "").trim().replace(/\/+$/, "");
        const SameOriginApi = window.STORY_REWRITE_SAME_ORIGIN_API === true;
        const Server = SameOriginApi
            ? String(window.location?.origin || "")
            : (ConfiguredServer || String(window.location?.origin || ""));
        if (!Server) return { authenticated: false, unavailable: true };

        const Controller = new AbortController();
        const Timeout = window.setTimeout(() => Controller.abort(), 10000);
        try {
            const Response = await window.fetch(Server + "/api/session/restore", {
                method: "POST",
                credentials: "include",
                headers: new window.Headers({ "Content-Type": "application/json" }),
                body: "{}",
                cache: "no-store",
                signal: Controller.signal
            });
            let Data = {};
            try { Data = await Response.json(); } catch {}

            if (!Response.ok) {
                Clear();
                return {
                    authenticated: false,
                    unavailable: Response.status >= 500,
                    status: Response.status
                };
            }

            if (!Install({
                sessionToken: Data?.sessionToken,
                bearerToken: Data?.bearerToken
            })) {
                Clear();
                return { authenticated: false, unavailable: false };
            }

            return { authenticated: true, profile: Data?.profile || null };
        } catch (Error) {
            return {
                authenticated: false,
                unavailable: true,
                error: String(Error?.message || "Session restore failed.")
            };
        } finally {
            window.clearTimeout(Timeout);
        }
    }

    function Restore() {
        if (HasCredentials()) return Promise.resolve({ authenticated: true });
        if (!RestorePromise) {
            RestorePromise = RestoreFromCookie().then(Result => {
                if (!HasCredentials()) RestorePromise = null;
                return Result;
            });
        }
        return RestorePromise;
    }

    const Ready = Restore();

    const PublicModule = Object.freeze({
        isAuthenticated: HasCredentials,
        restore: Restore,
        ready: Ready,
        install: Install,
        clear: Clear,
        markValidated: MarkValidated,
        wasRecentlyValidated: WasRecentlyValidated,
        fetch: AuthorizedFetch,
        socketAuth: SocketAuth
    });

    Object.defineProperty(window, "StoryAuthMemory", {
        value: PublicModule,
        configurable: false,
        enumerable: false,
        writable: false
    });
})();