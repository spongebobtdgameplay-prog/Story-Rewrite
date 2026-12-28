"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const BrowserMcp = require("../server-render-browser-mcp.js");

test("defines on-demand tools for the Render-hosted Chromium browser", () => {
    const Tools = BrowserMcp.ToolDefinitions();
    assert.deepEqual(Tools.map(Tool => Tool.name), [
        "browser_start_session",
        "browser_list_sessions",
        "browser_navigate",
        "browser_login_test_account",
        "browser_click",
        "browser_fill",
        "browser_press",
        "browser_observe",
        "browser_extract",
        "browser_screenshot",
        "browser_close_session"
    ]);
    assert.equal(BrowserMcp.IsTool("browser_start_session"), true);
    assert.equal(BrowserMcp.IsTool("browserbase_start_session"), false);
    assert.equal(BrowserMcp.RequiredScope("browser_start_session"), "chromium:run");
    assert.equal(BrowserMcp.RequiredScope("browser_list_sessions"), "chromium:read");
    assert.equal(BrowserMcp.RequiredScope("browser_observe"), "chromium:read");
    const StartDescription = Tools.find(Tool => Tool.name === "browser_start_session").description;
    const LoginDescription = Tools.find(Tool => Tool.name === "browser_login_test_account").description;
    const NavigateDescription = Tools.find(Tool => Tool.name === "browser_navigate").description;
    assert.match(StartDescription, /immediately call browser_login_test_account/);
    assert.match(LoginDescription, /browser_navigate is not needed first/);
    assert.match(LoginDescription, /browser_observe and browser_screenshot/);
    assert.match(NavigateDescription, /call browser_login_test_account directly/);
});

test("allows only HTTPS Story Rewrite navigation origins", () => {
    assert.equal(BrowserMcp.ValidateAllowedUrl("https://www.storyrewritegame.com/auth.html").ok, true);
    assert.equal(BrowserMcp.ValidateAllowedUrl("https://storyrewritegame.com/").ok, true);
    assert.equal(BrowserMcp.ValidateAllowedUrl("https://story-rewrite-iota.vercel.app/").ok, true);
    assert.equal(BrowserMcp.ValidateAllowedUrl("http://www.storyrewritegame.com/").ok, false);
    assert.equal(BrowserMcp.ValidateAllowedUrl("https://example.com/").ok, false);
    assert.equal(BrowserMcp.ValidateAllowedUrl("https://www.storyrewritegame.com:8443/").ok, false);
    assert.equal(BrowserMcp.ValidateAllowedUrl("https://user:pass@www.storyrewritegame.com/").ok, false);
});

test("rejects an unapproved destination before looking up or launching a browser session", async () => {
    const Result = await BrowserMcp.CallTool("browser_navigate", {
        url: "https://example.com/",
        sessionId: "00000000-0000-4000-8000-000000000001"
    });
    assert.equal(Result.isError, true);
    assert.match(Result.structuredContent.error, /restricted/);
});

test("requires a session identifier for page inspection and interactions", async () => {
    const Result = await BrowserMcp.CallTool("browser_observe", {});
    assert.equal(Result.isError, true);
    assert.match(Result.structuredContent.error, /sessionId/);
});


test("lists current browser sessions without starting a new Chromium process", async () => {
    const Result = await BrowserMcp.CallTool("browser_list_sessions", {});
    assert.equal(Result.isError, false);
    assert.equal(Result.structuredContent.ok, true);
    assert.equal(Array.isArray(Result.structuredContent.sessions), true);
    assert.equal(Result.structuredContent.activeCount, Result.structuredContent.sessions.length);
    assert.equal(Result.structuredContent.maxSessions, 2);
});

test("rejects arguments to the browser session list tool", async () => {
    const Result = await BrowserMcp.CallTool("browser_list_sessions", { sessionId: "unexpected" });
    assert.equal(Result.isError, true);
    assert.match(Result.structuredContent.error, /does not accept arguments/);
});


test("uses persistent shell authentication state as the login success signal", () => {
    assert.equal(BrowserMcp.IsAuthenticatedShellState({ authenticated: true, route: "main.html" }), true);
    // A stale auth iframe/URL does not override the shell's authenticated state.
    assert.equal(BrowserMcp.IsAuthenticatedShellState({ authenticated: true, route: "auth.html" }), true);
    assert.equal(BrowserMcp.IsAuthenticatedShellState({ authenticated: false, route: "main.html" }), false);
    assert.equal(BrowserMcp.IsAuthenticatedShellState(null), false);
});
