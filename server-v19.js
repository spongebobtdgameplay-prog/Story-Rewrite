const path = require("path");
const Module = require("module");

const OriginalCompile = Module.prototype._compile;
const TargetGeneratedServer = path.resolve(__dirname, "server-v8.js");
let ModerationPatchApplied = false;

Module.prototype._compile = function(Content, Filename) {
    if (Filename && path.resolve(Filename) === TargetGeneratedServer) {
        let Source = String(Content);

        const VersionAnchor = "const BackendVersion = 57;";
        if (Source.split(VersionAnchor).length !== 2) {
            throw new Error("server-v19 moderation patch failed: expected backend version 57 exactly once.");
        }
        Source = Source.replace(VersionAnchor, "const BackendVersion = 60;");

        const HelperAnchor = "function CleanExpiredJoinRequests(Room) {";
        if (Source.split(HelperAnchor).length !== 2) {
            throw new Error("server-v19 moderation patch failed: chat helper insertion anchor.");
        }
        const HelperCode = "const ModerationApiUrl = \"https://18.117.242.189/moderate\";\nconst ModerationRequestTimeoutMs = 4000;\nconst ModerationRetryDelayMs = 15000;\nlet ModerationUnavailableUntil = 0;\nlet ModerationFallbackLogged = false;\n\nconst ModerationFallbackWordsV19 = [\n    \"fuck\", \"fucking\", \"fucker\", \"shit\", \"bitch\", \"asshole\",\n    \"dick\", \"cunt\", \"nigger\", \"nigga\", \"faggot\", \"retard\"\n];\n\nfunction NormalizeChatLayoutTextV19(Value, MaximumLength = ChatMaxLength) {\n    return String(Value ?? \"\")\n        .replace(/\\r\\n?/g, \"\\n\")\n        .replace(/[\\u0000-\\u0008\\u000B\\u000C-\\u001F\\u007F]/g, \"\")\n        .trim()\n        .slice(0, Math.max(0, Number(MaximumLength) || 0));\n}\n\nfunction MaskChatProfanityV19(Value, MaximumLength = ChatMaxLength) {\n    let Text = NormalizeChatLayoutTextV19(Value, MaximumLength);\n\n    for (const Word of ModerationFallbackWordsV19) {\n        const Pattern = new RegExp(\"(^|[^a-z0-9])(\" + Word.split(\"\").join(\"\\\\s*\") + \")(?=$|[^a-z0-9])\", \"gi\");\n        Text = Text.replace(Pattern, (FullMatch, Prefix, WordMatch) =>\n            Prefix + WordMatch.replace(/[a-z]/gi, \"*\")\n        );\n    }\n\n    return Text;\n}\n\nfunction CensorChatTextLocalFallbackV19(Value) {\n    return MaskChatProfanityV19(Value, ChatMaxLength);\n}\n\nasync function CheckRemoteChatModeration(Value) {\n    const InputText = NormalizeChatLayoutTextV19(Value, ChatMaxLength);\n    if (!InputText) return { flagged: false, categories: [], fallback: false };\n\n    const ApiKey = String(process.env.MODERATION_API_KEY || \"\").trim();\n    if (!ApiKey) {\n        if (!ModerationFallbackLogged) {\n            console.warn(\"MODERATION_API_KEY is missing; using the local hardcoded chat fallback.\");\n        }\n        ModerationFallbackLogged = true;\n        return { flagged: false, categories: [], fallback: true };\n    }\n\n    if (Date.now() < ModerationUnavailableUntil) {\n        return { flagged: false, categories: [], fallback: true };\n    }\n\n    const Controller = new AbortController();\n    const Timeout = setTimeout(() => Controller.abort(), ModerationRequestTimeoutMs);\n    Timeout.unref?.();\n\n    try {\n        const ApiResponse = await fetch(ModerationApiUrl, {\n            method: \"POST\",\n            headers: {\n                \"Content-Type\": \"application/json\",\n                \"X-Moderation-Key\": ApiKey\n            },\n            body: JSON.stringify({ text: InputText }),\n            signal: Controller.signal\n        });\n\n        if (!ApiResponse.ok) {\n            throw new Error(\"Moderation server returned HTTP \" + ApiResponse.status + \".\");\n        }\n\n        const Result = await ApiResponse.json();\n        if (typeof Result?.flagged !== \"boolean\") {\n            throw new Error(\"Moderation server returned an invalid response.\");\n        }\n\n        ModerationUnavailableUntil = 0;\n        ModerationFallbackLogged = false;\n\n        return {\n            flagged: Result.flagged,\n            categories: Array.isArray(Result.flagged_categories)\n                ? Result.flagged_categories\n                    .filter(Category => typeof Category === \"string\")\n                    .slice(0, 7)\n                : [],\n            fallback: false\n        };\n    } catch (Error) {\n        ModerationUnavailableUntil = Date.now() + ModerationRetryDelayMs;\n\n        if (!ModerationFallbackLogged) {\n            console.warn(\n                \"EC2 moderation server unavailable; using the local hardcoded chat fallback.\",\n                String(Error?.message || Error).slice(0, 180)\n            );\n        }\n\n        ModerationFallbackLogged = true;\n        return { flagged: false, categories: [], fallback: true };\n    } finally {\n        clearTimeout(Timeout);\n    }\n}";
        Source = Source.replace(HelperAnchor, HelperCode + "\n\n" + HelperAnchor);

        const StoryBotQuestionAnchor = "const Question = String(Payload?.question || \"\")\n            .replace(/[\\u0000-\\u001F\\u007F]/g, \" \")\n            .replace(/\\s+/g, \" \")\n            .trim()\n            .slice(0, 1200);";
        if (Source.split(StoryBotQuestionAnchor).length !== 2) {
            throw new Error("server-v19 moderation patch failed: StoryBot question anchor.");
        }
        Source = Source.replace(StoryBotQuestionAnchor, "const Question = NormalizeChatLayoutTextV19(Payload?.question, 1200);");

        const StoryBotDisplayAnchor = '            text: "@StoryBot " + Question,';
        if (Source.split(StoryBotDisplayAnchor).length !== 2) {
            throw new Error("server-v19 moderation patch failed: StoryBot display message anchor.");
        }
        Source = Source.replace(StoryBotDisplayAnchor, '            text: MaskChatProfanityV19("@StoryBot " + Question, 1200),');

        const ChatHandlerStart = '    Socket.on("room:chat", async Payload => {';
        const ChatHandlerEnd = '    Socket.on("room:start", async (Payload, Reply = () => {}) => {';
        if (Source.split(ChatHandlerStart).length !== 2) {
            throw new Error("server-v19 moderation patch failed: expected one active room:chat handler.");
        }

        const StartIndex = Source.indexOf(ChatHandlerStart);
        const EndIndex = Source.indexOf(ChatHandlerEnd, StartIndex);
        if (StartIndex < 0 || EndIndex < 0) {
            throw new Error("server-v19 moderation patch failed: room:chat handler boundary.");
        }

        const NewChatHandler = "    Socket.on(\"room:chat\", async Payload => {\n        const Room = GetRoomForSocket(Socket);\n        if (!Room) return;\n        if (Room.chatBannedNames.has(Socket.data.username)) {\n            Socket.emit(\"room:chatError\", { error: \"The host has disabled your room chat.\" });\n            return;\n        }\n        if (!Payload || typeof Payload !== \"object\" || Array.isArray(Payload)) return;\n\n        const RawText = NormalizeChatLayoutTextV19(Payload.text, ChatMaxLength);\n        if (!RawText) return;\n        if (RawText.length > ChatMaxLength) {\n            Socket.emit(\"room:chatError\", { error: \"Messages are limited to \" + ChatMaxLength + \" characters.\" });\n            return;\n        }\n        if (!AllowChatMessage(Socket)) return;\n\n        const Stage = StagesData.stages[Room.stageId];\n        const VoteOption = ParseVoteOption(RawText, Stage);\n        if (VoteOption !== null && Room.status === \"playing\") {\n            ToggleRoomVote(Room, Socket, VoteOption, true);\n            return;\n        }\n\n        if (Socket.data.chatFilterBusy) {\n            Socket.emit(\"room:chatError\", { error: \"Your previous message is still being checked.\" });\n            return;\n        }\n\n        Socket.data.chatFilterBusy = true;\n\n        try {\n            const ModerationInput = MaskChatProfanityV19(RawText);\n            const HasUnmaskedContent = /[\p{L}\p{N}]/u.test(ModerationInput);\n            const Moderation = HasUnmaskedContent\n                ? await CheckRemoteChatModeration(ModerationInput)\n                : { flagged: false, categories: [], fallback: false };\n\n            if (GetRoomForSocket(Socket) !== Room || !Room.players.has(Socket.id)) return;\n\n            if (Moderation.flagged) {\n                const Detected = Moderation.categories.length\n                    ? Moderation.categories.map(Category => String(Category).replace(/_/g, \" \")).join(\", \")\n                    : \"Abusive content\";\n\n                Socket.emit(\"room:chatError\", { error: \"Your message was blocked by chat moderation.\" });\n                Socket.emit(\"room:contentWarning\", {\n                    detected: Detected,\n                    aiDetected: true,\n                    contentWarning: true\n                });\n                return;\n            }\n\n            const Text = Moderation.fallback\n                ? CensorChatTextLocalFallbackV19(RawText)\n                : MaskChatProfanityV19(RawText);\n            if (!Text) return;\n\n            const Message = { id: crypto.randomUUID(), username: Socket.data.username, text: Text, sentAt: Date.now() };\n            if (BlockSplitMessageAbuse(Room, Message, Socket)) return;\n\n            Room.messages.push(Message);\n            Room.messages = Room.messages.slice(-ChatHistoryLimit);\n            Io.to(Room.code).emit(\"room:chat\", Message);\n            // Manual reports are handled by the persistent review queue; no post-send auto-punishment.\n        } catch (Error) {\n            console.error(\"Chat moderation failed\", Error);\n            Socket.emit(\"room:chatError\", {\n                error: \"Chat moderation is temporarily unavailable.\"\n            });\n        } finally {\n            Socket.data.chatFilterBusy = false;\n        }\n    });";
        Source = Source.slice(0, StartIndex)
            + NewChatHandler + "\n\n"
            + Source.slice(EndIndex);


        const ReportHandlerAnchor = '    Socket.on("room:start", async (Payload, Reply = () => {}) => {';
        if (Source.split(ReportHandlerAnchor).length !== 2) {
            throw new Error("server-v19 moderation patch failed: persistent report handler insertion anchor.");
        }
                const ReportHandler = [
            '    Socket.on("room:report", async (Payload, Reply = () => {}) => {',
            '        try {',
            '            const Room = GetRoomForSocket(Socket);',
            '            const Reporter = Room?.players.get(Socket.id);',
            '            if (!Room || !Reporter) return Reply({ ok: false, error: "Join a room before reporting a message." });',
            '',
            '            const MessageId = String(Payload?.messageId || "").trim();',
            '            if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(MessageId)) {',
            '                return Reply({ ok: false, error: "That message cannot be reported." });',
            '            }',
            '',
            '            const Message = FindRoomMessage(Room, MessageId);',
            '            if (!Message || Message.bot || Message.system || Message.vote || String(Message.username || "").toLowerCase() === "storybot") {',
            '                return Reply({ ok: false, error: "That message is no longer available to report." });',
            '            }',
            '',
            '            const ReporterUsername = NormalizeUsername(Reporter.username || Socket.data.username);',
            '            const ReportedUsername = NormalizeUsername(Message.username);',
            '            if (!ReporterUsername || !ReportedUsername || UsernameKey(ReporterUsername) === UsernameKey(ReportedUsername)) {',
            '                return Reply({ ok: false, error: "You cannot report your own message." });',
            '            }',
            '',
            '            const Now = Date.now();',
            '            const RecentReports = Array.isArray(Socket.data.chatReportTimes)',
            '                ? Socket.data.chatReportTimes.filter(Time => Now - Time < 10 * 60 * 1000)',
            '                : [];',
            '            if (RecentReports.length >= 10) {',
            '                Socket.data.chatReportTimes = RecentReports;',
            '                return Reply({ ok: false, error: "You have reached the report limit. Try again later." });',
            '            }',
            '            RecentReports.push(Now);',
            '            Socket.data.chatReportTimes = RecentReports;',
            '',
            '            const Messages = Array.isArray(Room.messages) ? Room.messages : [];',
            '            const MessageIndex = Messages.findIndex(Entry => String(Entry?.id || "") === MessageId);',
            '            const Context = MessageIndex >= 0',
            '                ? Messages.slice(Math.max(0, MessageIndex - 5), Math.min(Messages.length, MessageIndex + 6))',
            '                : [Message];',
            '            const ConversationContext = Context.map(Entry => ({',
            '                username: String(Entry?.username || "Player").slice(0, 32),',
            '                text: String(Entry?.text || "").slice(0, 260),',
            '                sentAt: Math.max(0, Math.floor(Number(Entry?.sentAt) || 0)),',
            '                reported: String(Entry?.id || "") === MessageId',
            '            }));',
            '',
            '            const Runtime = GetThinkRuntime();',
            '            if (typeof Runtime.enqueueChatReport !== "function") {',
            '                throw new Error("The persistent report queue is not available.");',
            '            }',
            '            const Stored = await Runtime.enqueueChatReport({',
            '                reportId: crypto.randomUUID(),',
            '                roomCode: Room.code,',
            '                messageId: MessageId,',
            '                reporterUsername: ReporterUsername,',
            '                reportedUsername: ReportedUsername,',
            '                messageText: String(Message.text || "").slice(0, ChatMaxLength),',
            '                messageSentAt: Math.max(0, Math.floor(Number(Message.sentAt) || Now)),',
            '                conversationContext: ConversationContext',
            '            });',
            '            if (!Stored?.ok) return Reply({ ok: false, error: Stored?.error || "That report could not be saved." });',
            '',
            '            return Reply({',
            '                ok: true,',
            '                reportId: String(Stored.reportId || ""),',
            '                status: "pending",',
            '                safetybotStatus: "queued"',
            '            });',
            '        } catch (Error) {',
            '            console.error("Persistent chat report queue failed", String(Error?.message || Error).slice(0, 180));',
            '            return Reply({ ok: false, error: "The report queue is temporarily unavailable. Try again shortly." });',
            '        }',
            '    });'
        ].join("\n");
        Source = Source.replace(ReportHandlerAnchor, ReportHandler + "\n\n" + ReportHandlerAnchor);

        ModerationPatchApplied = true;
        return OriginalCompile.call(this, Source, Filename);
    }

    return OriginalCompile.call(this, Content, Filename);
};

try {
    require("./server-v18.js");
} finally {
    Module.prototype._compile = OriginalCompile;
}

if (!ModerationPatchApplied) {
    throw new Error("server-v19 moderation patch did not attach to the active backend.");
}
