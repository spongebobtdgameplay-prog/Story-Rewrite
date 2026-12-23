(() => {
    "use strict";
    let Host = window;
    try {
        if (window.parent && window.parent !== window) Host = window.parent;
    } catch {}
    const AuthMemory = Host.StoryAuthMemory || null;
    window.StoryMemorySessionReady = Promise.resolve({
        authenticated: Boolean(AuthMemory && AuthMemory.isAuthenticated())
    });
})();