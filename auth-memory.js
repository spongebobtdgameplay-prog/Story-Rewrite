(() => {
    "use strict";

    // The credentials stay in this closure for the lifetime of the top-level
    // Story Rewrite shell. They are never written to cookies or Web Storage.
    let SessionCredential = "";
    let BearerCredential = "";
    let LastValidatedAt = 0;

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

        RequestOptions.credentials = "omit";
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

    const PublicModule = Object.freeze({
        isAuthenticated: HasCredentials,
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