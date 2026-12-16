"use strict";

const path = require("path");
const Module = require("module");

const OriginalCompile = Module.prototype._compile;
const TargetGeneratedServer = path.resolve(__dirname, "server-v8.js");
let ChatFilterPatchApplied = false;

Module.prototype._compile = function(Content, Filename) {
    if (Filename && path.resolve(Filename) === TargetGeneratedServer) {
        let Source = String(Content);

        const VersionAnchor = "const BackendVersion = 71;";
        if (Source.split(VersionAnchor).length !== 2) {
            throw new Error("server-v28 chat filter patch failed: expected backend version 71 exactly once.");
        }
        Source = Source.replace(VersionAnchor, "const BackendVersion = 72;");

        const HelperAnchor = "function CleanExpiredJoinRequests(Room) {";
        if (Source.split(HelperAnchor).length !== 2) {
            throw new Error("server-v28 chat filter patch failed: moderation helper insertion anchor.");
        }

        const Helpers = "\nconst StoryRewriteChatFilterV28 = require(\"./chat-filter.js\");\n\nNormalizeChatLayoutTextV19 = function(Value, MaximumLength = ChatMaxLength) {\n    return StoryRewriteChatFilterV28.normalizeForModeration(Value)\n        .replace(/\\r\\n?/g, \"\\n\")\n        .trim()\n        .slice(0, Math.max(0, Number(MaximumLength) || 0));\n};\n\nMaskChatProfanityV19 = function(Value, MaximumLength = ChatMaxLength) {\n    return StoryRewriteChatFilterV28.mask(Value).slice(0, Math.max(0, Number(MaximumLength) || 0));\n};\n\nDetectSplitProfanitySequenceV20 = function(Room, Username, CurrentText) {\n    const Recent = (Array.isArray(Room.messages) ? Room.messages : [])\n        .slice(-7)\n        .filter(Message => String(Message?.username || \"\").toLowerCase() === String(Username || \"\").toLowerCase())\n        .map(Message => String(Message?.text || \"\").replace(/[^\\p{L}\\p{N}]/gu, \"\").toLowerCase())\n        .filter(Part => Part.length > 0 && Part.length <= 2);\n    const Current = String(CurrentText || \"\").replace(/[^\\p{L}\\p{N}]/gu, \"\").toLowerCase();\n    if (!Current || Current.length > 2) return false;\n    return StoryRewriteChatFilterV28.isBlocked([...Recent, Current].slice(-8).join(\"\"));\n};\n\nconst OriginalCheckRemoteChatModerationV28 = CheckRemoteChatModeration;\nCheckRemoteChatModeration = async function(Value) {\n    const InputText = NormalizeChatLayoutTextV19(Value, ChatMaxLength);\n    const KeywordHits = StoryRewriteChatFilterV28.findBlockedTerms(InputText);\n\n    // Send decoded, unmasked wording to the moderation AI. The local lexicon is\n    // a deterministic backstop, not a replacement for the remote assessment.\n    const Remote = await OriginalCheckRemoteChatModerationV28(InputText);\n    const Categories = [...new Set([\n        ...(Array.isArray(Remote?.categories) ? Remote.categories : []),\n        ...(KeywordHits.length ? [\"profanity\"] : [])\n    ])].slice(0, 7);\n\n    return {\n        ...Remote,\n        flagged: Boolean(Remote?.flagged || KeywordHits.length),\n        categories: Categories,\n        aiDetected: Remote?.flagged === true,\n        keywordDetected: KeywordHits.length > 0\n    };\n};\n";
        Source = Source.replace(HelperAnchor, Helpers + "\n\n" + HelperAnchor);

        const ModerationInputAnchor = "            const ModerationInput = MaskChatProfanityV19(RawText);";
        if (Source.split(ModerationInputAnchor).length !== 2) {
            throw new Error("server-v28 chat filter patch failed: moderation input anchor.");
        }
        Source = Source.replace(
            ModerationInputAnchor,
            "            const ModerationInput = NormalizeChatLayoutTextV19(RawText, ChatMaxLength);"
        );

        const AiIndicatorAnchor = "                    aiDetected: true,";
        if (Source.split(AiIndicatorAnchor).length !== 2) {
            throw new Error("server-v28 chat filter patch failed: content warning metadata anchor.");
        }
        Source = Source.replace(
            AiIndicatorAnchor,
            "                    aiDetected: Moderation.aiDetected === true,\n" +
            "                    keywordDetected: Moderation.keywordDetected === true,"
        );

        ChatFilterPatchApplied = true;
        return OriginalCompile.call(this, Source, Filename);
    }

    return OriginalCompile.call(this, Content, Filename);
};

try {
    require("./server-v27.js");
} finally {
    Module.prototype._compile = OriginalCompile;
}

if (!ChatFilterPatchApplied) {
    throw new Error("server-v28 chat filter patch did not attach to the active backend.");
}
