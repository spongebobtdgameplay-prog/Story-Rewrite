(() => {
    "use strict";
    let Host = window;
    try {
        if (window.parent && window.parent !== window) Host = window.parent;
    } catch {}
    const AuthMemory = Host.StoryAuthMemory || window.StoryAuthMemory || null;
    const Ready = AuthMemory?.ready || AuthMemory?.restore?.() || Promise.resolve({ authenticated: false });
    window.StoryMemorySessionReady = Promise.resolve(Ready).catch(Error => ({
        authenticated: false,
        unavailable: true,
        error: String(Error?.message || "Session restore failed.")
    }));
})();
