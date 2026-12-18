function GetChatReporterUsername() {
    if (typeof CurrentProfile !== "undefined" && CurrentProfile?.username) return CurrentProfile.username;
    if (typeof Profile !== "undefined" && Profile?.username) return Profile.username;
    return "";
}

function GetChatModerationSocket() {
    if (typeof MultiplayerSocket !== "undefined") return MultiplayerSocket;
    return null;
}

let StoryAbuseWarningTimer = null;

function EnsureAbuseWarningStyles() {
    if (document.getElementById("StoryAbuseWarningStyles")) return;

    const Style = document.createElement("style");
    Style.id = "StoryAbuseWarningStyles";
    Style.textContent = `
.StoryAbuseWarningBanner{position:fixed;left:50%;bottom:22px;z-index:120000;width:min(720px,calc(100vw - 30px));box-sizing:border-box;padding:12px 16px;display:flex;align-items:center;gap:14px;border:1px solid rgba(208,117,83,.7);border-radius:7px;background:#321b13;box-shadow:0 14px 42px rgba(0,0,0,.42);color:#f5dfbf;transform:translate(-50%,0);opacity:1;transition:opacity .18s ease,transform .18s ease;pointer-events:none}
.StoryAbuseWarningBanner.Hidden{opacity:0;transform:translate(-50%,12px);visibility:hidden}
.StoryAbuseWarningMark{flex:0 0 auto;padding:5px 8px;border-radius:5px;background:#8f3c30;color:#fff1df;font:900 10px/1 system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase}
.StoryAbuseWarningCopy{min-width:0;display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
.StoryAbuseWarningCopy strong{color:#ffe3b9;font:900 14px/1.2 system-ui,sans-serif}
.StoryAbuseWarningCopy span{color:#d9bea0;font:650 13px/1.35 system-ui,sans-serif}
.StoryAbuseWarningCount{margin-left:auto;flex:0 0 auto;color:#f1c88d;font:900 12px/1 system-ui,sans-serif}
@media(max-width:620px){.StoryAbuseWarningBanner{bottom:12px;align-items:flex-start}.StoryAbuseWarningCopy{display:block}.StoryAbuseWarningCopy strong,.StoryAbuseWarningCopy span{display:block}.StoryAbuseWarningCopy span{margin-top:3px}.StoryAbuseWarningCount{margin-left:0}}
`;
    document.head.appendChild(Style);
}

function ShowAbuseContentWarning(Payload = {}) {
    EnsureAbuseWarningStyles();

    let Banner = document.getElementById("StoryAbuseWarningBanner");
    if (!Banner) {
        Banner = document.createElement("div");
        Banner.id = "StoryAbuseWarningBanner";
        Banner.className = "StoryAbuseWarningBanner Hidden";
        Banner.setAttribute("role", "status");
        Banner.setAttribute("aria-live", "assertive");
        Banner.innerHTML = `
            <div class="StoryAbuseWarningMark">Warning</div>
            <div class="StoryAbuseWarningCopy">
                <strong id="StoryAbuseWarningDetected">Detected: Abusive content</strong>
                <span id="StoryAbuseWarningMessage">Abusive content is not allowed.</span>
            </div>
            <div class="StoryAbuseWarningCount" id="StoryAbuseWarningCount"></div>
        `;
        document.body.appendChild(Banner);
    }

    const Detected = String(Payload?.detected || Payload?.category || "Abusive or harmful content").trim();
    const Strikes = Number(Payload?.strikes || 0);
    const TimedOut = Boolean(Payload?.timedOut || Payload?.muted);

    const DetectedNode = document.getElementById("StoryAbuseWarningDetected");
    const MessageNode = document.getElementById("StoryAbuseWarningMessage");
    const CountNode = document.getElementById("StoryAbuseWarningCount");

    if (DetectedNode) DetectedNode.textContent = `Detected: ${Detected}`;
    if (MessageNode) {
        MessageNode.textContent = TimedOut
            ? "Repeated abuse triggered a chat timeout."
            : "Abusive content is not allowed. Continued abuse can lead to reports, timeouts, or account action.";
    }
    if (CountNode) CountNode.textContent = Strikes > 0 ? `Warning ${Math.min(Strikes, 3)}/3` : "";

    Banner.classList.remove("Hidden");

    if (StoryAbuseWarningTimer) clearTimeout(StoryAbuseWarningTimer);
    StoryAbuseWarningTimer = setTimeout(() => {
        Banner.classList.add("Hidden");
    }, TimedOut ? 9000 : 6500);
}

function ShowChatModerationNotice(Text, Good = false) {
    if (typeof ShowRoomStatus === "function") {
        ShowRoomStatus(Text, Good);
        return;
    }

    const Status = document.getElementById("StatusText");
    if (Status) {
        Status.className = "StatusText " + (Good ? "Good" : "Bad");
        Status.textContent = Text;
    }
}

function SubmitChatReport(Message, Button) {
    const Socket = GetChatModerationSocket();
    if (!Socket?.connected || !Message?.id || Button.disabled) {
        ShowChatModerationNotice("The report could not be sent while multiplayer is reconnecting.");
        return;
    }

    Button.disabled = true;
    Button.setAttribute("aria-busy", "true");
    Button.textContent = "Sending…";

    Socket.timeout(20000).emit("room:report", { messageId: Message.id }, (Error, Result) => {
        Button.removeAttribute("aria-busy");
        if (Error || !Result?.ok) {
            Button.disabled = false;
            Button.textContent = "Report";
            ShowChatModerationNotice(Result?.error || "The report service did not respond. Try again.");
            return;
        }

        Button.dataset.reportId = Result.reportId || "";
        Button.textContent = "Queued";
        Button.disabled = true;
        Button.setAttribute("aria-label", "Message added to the moderation queue");
        ShowChatModerationNotice(
            "Report saved. SafetyBot will add an assessment; an authorized moderator makes the decision.",
            true
        );
    });
}

let ChatReportMenuDismissalInstalled = false;

function AttachChatReportControl(Element, Message) {
    if (!Element || !Message?.id) return;

    Element.dataset.messageId = Message.id;
    const ReporterUsername = GetChatReporterUsername();
    if (
        !ReporterUsername
        || Message.username === ReporterUsername
        || Message.bot
        || Message.system
        || Message.vote
        || Message.username === "StoryBot"
        || Element.querySelector(".ChatMessageActions")
    ) {
        return;
    }

    const Content = document.createElement("div");
    Content.className = "ChatMessageContent";
    while (Element.firstChild) Content.appendChild(Element.firstChild);
    Element.appendChild(Content);

    const Actions = document.createElement("div");
    Actions.className = "ChatMessageActions";

    const MoreButton = document.createElement("button");
    MoreButton.className = "ChatMessageMoreButton";
    MoreButton.type = "button";
    MoreButton.setAttribute("aria-label", "More message actions");
    MoreButton.setAttribute("aria-haspopup", "menu");
    MoreButton.setAttribute("aria-expanded", "false");
    MoreButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.7" fill="currentColor"></circle><circle cx="12" cy="12" r="1.7" fill="currentColor"></circle><circle cx="19" cy="12" r="1.7" fill="currentColor"></circle></svg>';

    const Menu = document.createElement("div");
    Menu.className = "ChatMessageActionMenu";
    Menu.hidden = true;
    Menu.setAttribute("role", "menu");

    const ReportButton = document.createElement("button");
    ReportButton.className = "ChatReportButton";
    ReportButton.type = "button";
    ReportButton.setAttribute("role", "menuitem");
    ReportButton.textContent = "Report message";
    ReportButton.addEventListener("click", Event => {
        Event.stopPropagation();
        Menu.hidden = true;
        MoreButton.setAttribute("aria-expanded", "false");
        SubmitChatReport(Message, ReportButton);
    });

    MoreButton.addEventListener("click", Event => {
        Event.stopPropagation();
        const Opening = Menu.hidden;
        document.querySelectorAll(".ChatMessageActionMenu:not([hidden])").forEach(OpenMenu => {
            OpenMenu.hidden = true;
            OpenMenu.parentElement?.querySelector(".ChatMessageMoreButton")?.setAttribute("aria-expanded", "false");
        });
        Menu.hidden = !Opening;
        MoreButton.setAttribute("aria-expanded", String(Opening));
    });

    Menu.appendChild(ReportButton);
    Actions.append(MoreButton, Menu);
    Element.appendChild(Actions);

    if (!ChatReportMenuDismissalInstalled) {
        ChatReportMenuDismissalInstalled = true;
        document.addEventListener("pointerdown", Event => {
            if (Event.target instanceof Element && Event.target.closest(".ChatMessageActions")) return;
            document.querySelectorAll(".ChatMessageActionMenu:not([hidden])").forEach(OpenMenu => {
                OpenMenu.hidden = true;
                OpenMenu.parentElement?.querySelector(".ChatMessageMoreButton")?.setAttribute("aria-expanded", "false");
            });
        });
        document.addEventListener("keydown", Event => {
            if (Event.key !== "Escape") return;
            document.querySelectorAll(".ChatMessageActionMenu:not([hidden])").forEach(OpenMenu => {
                OpenMenu.hidden = true;
                const Trigger = OpenMenu.parentElement?.querySelector(".ChatMessageMoreButton");
                Trigger?.setAttribute("aria-expanded", "false");
                Trigger?.focus();
            });
        });
    }
}

function WrapChatReportRenderers() {
    if (typeof AppendChat === "function" && !AppendChat.ReportWrapped) {
        const BaseAppendChat = AppendChat;
        const WrappedAppendChat = function(Message, ...Rest) {
            const Result = BaseAppendChat(Message, ...Rest);
            const Element = Result?.nodeType === 1 ? Result : document.getElementById("ChatMessages")?.lastElementChild;
            AttachChatReportControl(Element, Message);
            return Result;
        };
        WrappedAppendChat.ReportWrapped = true;
        AppendChat = WrappedAppendChat;
    }

    if (typeof AppendGameChat === "function" && !AppendGameChat.ReportWrapped) {
        const BaseAppendGameChat = AppendGameChat;
        const WrappedAppendGameChat = function(Message, ...Rest) {
            const Result = BaseAppendGameChat(Message, ...Rest);
            AttachChatReportControl(document.getElementById("GameChatMessages")?.lastElementChild, Message);
            return Result;
        };
        WrappedAppendGameChat.ReportWrapped = true;
        AppendGameChat = WrappedAppendGameChat;
    }
}

function CensorModeratedChatMessage(MessageId, Text = "*") {
    if (!MessageId) return;

    const SafeText = String(Text || "*");
    for (const Element of document.querySelectorAll("[data-message-id]")) {
        if (Element.dataset.messageId !== MessageId) continue;

        let TextNode = null;
        for (const Node of Element.childNodes) {
            if (Node.nodeType === Node.TEXT_NODE) {
                TextNode = Node;
                break;
            }
        }

        if (TextNode) TextNode.nodeValue = SafeText;
        else Element.appendChild(document.createTextNode(SafeText));
    }

    try {
        if (typeof MultiplayerState !== "undefined") {
            const Message = MultiplayerState?.messages?.find?.(
                Entry => String(Entry?.id || "") === MessageId
            );
            if (Message) Message.text = SafeText;
        }
    } catch {}
}

function RemoveModeratedChatMessage(MessageId) {
    if (!MessageId) return;
    for (const Element of document.querySelectorAll("[data-message-id]")) {
        if (Element.dataset.messageId === MessageId) Element.remove();
    }
}

function BindChatModerationSocket(Socket) {
    if (!Socket || Socket.ChatModerationBound) return;
    Socket.ChatModerationBound = true;

    Socket.on("room:chatRemoved", Payload => {
        RemoveModeratedChatMessage(String(Payload?.messageId || ""));
    });

    Socket.on("room:chatCensored", Payload => {
        CensorModeratedChatMessage(
            String(Payload?.messageId || ""),
            String(Payload?.text || "*")
        );
    });

    Socket.on("room:contentWarning", Payload => {
        ShowAbuseContentWarning(Payload || {});
    });

    Socket.on("room:moderationResult", Payload => {
        ShowAbuseContentWarning(Payload || {});
    });
}

WrapChatReportRenderers();

function StartChatModerationBindings() {
    const Socket = GetChatModerationSocket();
    if (Socket) BindChatModerationSocket(Socket);
}

if (typeof BindSocket === "function") {
    const BaseReportingBindSocket = BindSocket;
    BindSocket = function(Socket) {
        BaseReportingBindSocket(Socket);
        BindChatModerationSocket(Socket);
    };
}

if (typeof StartMultiplayer === "function" && document.body.classList.contains("GamePage")) {
    const BaseReportingStartMultiplayer = StartMultiplayer;
    StartMultiplayer = function() {
        BaseReportingStartMultiplayer();
        setTimeout(StartChatModerationBindings, 0);
    };
}

StartChatModerationBindings();
const ChatModerationBindTimer = setInterval(StartChatModerationBindings, 500);
setTimeout(() => clearInterval(ChatModerationBindTimer), 30000);


(function InstallStoryTermsWarning() {
    const StyleId = "StoryTermsWarningModalStyles";
    let WarningTimer = null;
    let CloseWarning = null;

    if (!document.getElementById(StyleId)) {
        const Style = document.createElement("style");
        Style.id = StyleId;
        Style.textContent = `
.StoryTermsWarningOverlay{position:fixed;inset:0;z-index:2147483000;display:grid;place-items:center;padding:22px;background:rgba(10,8,12,.78);backdrop-filter:blur(8px)}
.StoryTermsWarningCard{width:min(620px,calc(100vw - 34px));max-height:min(720px,calc(100vh - 44px));overflow:auto;box-sizing:border-box;padding:28px 30px 24px;border:1px solid rgba(221,169,108,.34);border-radius:22px;background: var(--story-gradient-token-164);box-shadow:0 28px 90px rgba(0,0,0,.58);color:#f8ecd7}
.StoryTermsWarningEyebrow{font:900 11px/1 system-ui,sans-serif;letter-spacing:.12em;text-transform:uppercase;color:#d9a765;margin-bottom:9px}
.StoryTermsWarningCard h2{margin:0;color:#fff2d9;font:900 28px/1.05 Georgia,"Times New Roman",serif}
.StoryTermsWarningLead{margin:12px 0 18px;color:#dfceb5;font:600 14px/1.55 system-ui,sans-serif}
.StoryTermsWarningCard h3{margin:18px 0 7px;color:#ffd89d;font:900 15px/1.2 system-ui,sans-serif}
.StoryTermsWarningCard p{margin:0;color:#d7c7b0;font:550 13px/1.55 system-ui,sans-serif}
.StoryTermsWarningRule{margin:18px 0;padding:13px 14px;border:1px solid rgba(221,169,108,.2);border-radius:13px;background:rgba(255,255,255,.035)}
.StoryTermsWarningRule strong{color:#fff0d2}
.StoryTermsWarningActions{display:flex;justify-content:flex-end;margin-top:22px}
.StoryTermsWarningAcknowledge{min-width:140px;border:0;border-radius:12px;padding:11px 17px;background:#d19a54;color:#1c130a;font:900 13px/1 system-ui,sans-serif;cursor:pointer}
.StoryTermsWarningTermsButton{min-width:140px;border:1px solid rgba(209,154,84,.42);border-radius:12px;padding:11px 17px;background:transparent;color:#f0cf9a;font:850 13px/1 system-ui,sans-serif;cursor:pointer}
`;
        document.head.appendChild(Style);
    }

    window.ShowAbuseContentWarning = function(Payload = {}) {
        const Strikes = Math.max(0, Number(Payload?.strikes) || 0);
        const ImmediateFlag = Payload?.aiDetected === true && Payload?.contentWarning === true;
        const ConfirmedReview = Strikes > 0;
        if (!ImmediateFlag && !ConfirmedReview) return;

        let Overlay = document.getElementById("StoryTermsWarningOverlay");
        if (!Overlay) {
            Overlay = document.createElement("div");
            Overlay.id = "StoryTermsWarningOverlay";
            Overlay.className = "StoryTermsWarningOverlay";
            Overlay.setAttribute("role", "dialog");
            Overlay.setAttribute("aria-modal", "true");
            Overlay.setAttribute("aria-labelledby", "StoryTermsWarningTitle");
            Overlay.innerHTML = `
                <div class="StoryTermsWarningCard">
                    <div class="StoryTermsWarningEyebrow">Story Rewrite multiplayer</div>
                    <h2 id="StoryTermsWarningTitle">Chat warning</h2>
                    <div class="StoryTermsWarningLead">The multiplayer moderation filter flagged this message.</div>
                    <h3>Terms &amp; Conditions</h3>
                    <p>Multiplayer chat must not contain profanity, slurs, targeted harassment, threats, or other abusive conduct.</p>
                    <div class="StoryTermsWarningRule"><strong>Context matters:</strong> A filter flag or report is not proof of a violation. Reports enter a review queue; SafetyBot's assessment is advisory, and an authorized human moderator records the decision. Attempts to bypass chat filters by splitting abusive terms into fragments can also count as a violation.</div>
                    <h3>What happens next</h3>
                    <p>Confirmed violations add warnings. Three confirmed warnings trigger a 10-minute automatic chat timeout.</p>
                    <div class="StoryTermsWarningActions">
                        <button class="StoryTermsWarningTermsButton" id="StoryTermsWarningViewTerms" type="button">Read Terms of Service</button>
                        <button class="StoryTermsWarningAcknowledge" id="StoryTermsWarningAcknowledge" type="button">I Understand</button>
                    </div>
                </div>
            `;
            document.body.appendChild(Overlay);

            Overlay.querySelector("#StoryTermsWarningViewTerms")?.addEventListener("click", () => {
                if (typeof StoryNavigate === "function") StoryNavigate("terms.html");
                else window.location.href = "terms.html";
            });

            const Escape = Event => {
                if (Event.key === "Escape") CloseWarning?.();
            };
            CloseWarning = () => {
                if (WarningTimer) clearTimeout(WarningTimer);
                WarningTimer = null;
                Overlay?.remove();
                document.removeEventListener("keydown", Escape);
                CloseWarning = null;
            };
            Overlay.querySelector("#StoryTermsWarningAcknowledge")?.addEventListener("click", () => CloseWarning?.());
            document.addEventListener("keydown", Escape);
        }

        const Lead = Overlay.querySelector(".StoryTermsWarningLead");
        if (Lead) {
            const Detected = String(Payload?.detected || "Abusive content detected.").trim();
            if (Payload?.timedOut === true || Payload?.muted === true) {
                Lead.textContent = Detected + " Three confirmed warnings were reached; chat is timed out for 10 minutes.";
            } else if (ConfirmedReview) {
                Lead.textContent = Detected + " A confirmed moderation warning was recorded. Warning " + Math.min(Strikes, 3) + "/3.";
            } else {
                Lead.textContent = Detected + " The message was blocked by the initial moderation filter; this flag alone is not an abuse strike.";
            }
        }

        if (WarningTimer) clearTimeout(WarningTimer);
        WarningTimer = setTimeout(() => CloseWarning?.(), 6500);
    };
})();
