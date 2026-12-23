"use strict";

const COOKIE_NAME = "__Host-SRWAuthV1";
const COOKIE_MAX_AGE_SECONDS = 90 * 24 * 60 * 60;

function isValidPair(SessionToken, BearerToken) {
    return /^srs_[A-Za-z0-9_-]{60,80}$/.test(String(SessionToken || ""))
        && /^srb_[A-Za-z0-9_-]{60,80}$/.test(String(BearerToken || ""));
}

function read(Request) {
    const Header = String(Request?.headers?.cookie || "");
    if (!Header) return null;

    for (const Part of Header.split(";")) {
        const Segment = Part.trim();
        if (!Segment.startsWith(COOKIE_NAME + "=")) continue;

        let Value = "";
        try {
            Value = decodeURIComponent(Segment.slice(COOKIE_NAME.length + 1));
        } catch {
            return null;
        }

        const Separator = Value.indexOf(".");
        if (Separator <= 0 || Separator !== Value.lastIndexOf(".")) return null;
        const SessionToken = Value.slice(0, Separator);
        const BearerToken = Value.slice(Separator + 1);
        return isValidPair(SessionToken, BearerToken)
            ? { sessionToken: SessionToken, bearerToken: BearerToken }
            : null;
    }

    return null;
}

function set(Response, Credentials) {
    const SessionToken = String(Credentials?.sessionToken || "");
    const BearerToken = String(Credentials?.bearerToken || "");
    if (!isValidPair(SessionToken, BearerToken)) {
        throw new TypeError("Cannot persist an invalid Story Rewrite credential pair.");
    }

    const Value = encodeURIComponent(SessionToken + "." + BearerToken);
    Response.setHeader(
        "Set-Cookie",
        COOKIE_NAME + "=" + Value
            + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=" + COOKIE_MAX_AGE_SECONDS
    );
}

function clear(Response) {
    Response.setHeader(
        "Set-Cookie",
        COOKIE_NAME + "=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT"
    );
}

module.exports = Object.freeze({
    COOKIE_NAME,
    COOKIE_MAX_AGE_SECONDS,
    isValidPair,
    read,
    set,
    clear
});
