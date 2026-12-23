(() => {
    "use strict";
    let Host = window;
    try {
        if (window.parent && window.parent !== window) Host = window.parent;
    } catch {}
    const AuthMemory = Host.StoryAuthMemory || null;
    const Ready = Promise.resolve({
        authenticated: Boolean(AuthMemory && AuthMemory.isAuthenticated())
    });
    window.StoryCookieSessionReady = Ready;
    window.StoryMemorySessionReady = Ready;
})();