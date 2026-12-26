"use strict";

const MAX_NONCE = 5000000;
const Encoder = new TextEncoder();

function HasRequiredLeadingZeroBits(Digest, Bits) {
    const FullBytes = Math.floor(Bits / 8);
    const RemainingBits = Bits % 8;

    for (let Index = 0; Index < FullBytes; Index += 1) {
        if (Digest[Index] !== 0) return false;
    }

    if (RemainingBits > 0) {
        const Mask = 0xff << (8 - RemainingBits);
        if ((Digest[FullBytes] & Mask) !== 0) return false;
    }

    return true;
}

self.addEventListener("message", async Event => {
    const Challenge = String(Event?.data?.challenge || "");
    const DifficultyBits = Math.max(1, Math.min(24, Math.trunc(Number(Event?.data?.difficultyBits) || 16)));

    if (!/^[A-Za-z0-9_-]{40,64}$/.test(Challenge)) {
        self.postMessage({ error: "The room security challenge was invalid. Try again." });
        return;
    }

    if (!self.crypto?.subtle) {
        self.postMessage({ error: "This browser does not support the room security check." });
        return;
    }

    try {
        for (let Nonce = 0; Nonce <= MAX_NONCE; Nonce += 1) {
            const Payload = Encoder.encode(Challenge + ":" + String(Nonce));
            const Digest = new Uint8Array(await self.crypto.subtle.digest("SHA-256", Payload));
            if (HasRequiredLeadingZeroBits(Digest, DifficultyBits)) {
                self.postMessage({ ok: true, nonce: String(Nonce) });
                return;
            }

            if (Nonce > 0 && Nonce % 16384 === 0) {
                self.postMessage({ progress: Nonce });
            }
        }

        self.postMessage({ error: "The room security check did not finish. Please try again." });
    } catch (Error) {
        self.postMessage({ error: "The room security check failed. Please try again." });
    }
});
