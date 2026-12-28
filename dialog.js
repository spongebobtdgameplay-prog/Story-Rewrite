function EnsureStoryLifeHeartVisuals() {
    if (document.head.querySelector('style[data-story-life-hearts="1"]')) return;

    const Style = document.createElement("style");
    Style.setAttribute("data-story-life-hearts", "1");
    Style.textContent = `
        .LifeHeart.StoryHeartActive {
            color: #ff1738 !important;
            transform-origin: center;
            animation: StoryRewriteLifeHeartPulse .86s cubic-bezier(.34,1.56,.64,1) infinite !important;
            will-change: transform, filter;
        }
        .LifeHeart.StoryHeartActive svg,
        .LifeHeart.StoryHeartActive path {
            fill: #ff1738 !important;
            color: #ff1738 !important;
        }
        .LifeHeart.StoryHeartEmpty,
        .LifeHeart.StoryHeartEmpty svg,
        .LifeHeart.StoryHeartEmpty path {
            color: #6d625d !important;
        }
        .LifeHeart.StoryHeartEmpty svg,
        .LifeHeart.StoryHeartEmpty path {
            fill: #6d625d !important;
        }
        .LifeHeart.StoryHeartEmpty {
            animation: none !important;
            filter: none !important;
        }
        .LifeHeart.StoryHeartActive svg {
            filter:
                drop-shadow(0 0 3px rgba(255, 23, 56, .9))
                drop-shadow(0 0 8px rgba(255, 23, 56, .7))
                drop-shadow(0 0 16px rgba(255, 23, 56, .45));
        }
        .LivesHearts .LifeHeart.StoryHeartActive:nth-child(2) {
            animation-delay: .14s !important;
        }
        .LivesHearts .LifeHeart.StoryHeartActive:nth-child(3) {
            animation-delay: .28s !important;
        }
        @keyframes StoryRewriteLifeHeartPulse {
            0%, 100% { transform: scale(1); filter: brightness(1); }
            10% { transform: scale(1.06); filter: brightness(1.08); }
            20% { transform: scale(1.24); filter: brightness(1.34); }
            32% { transform: scale(1.03); filter: brightness(1.05); }
            43% { transform: scale(1.14); filter: brightness(1.2); }
            56% { transform: scale(1); filter: brightness(1); }
        }
    `;
    document.head.appendChild(Style);
}
let Data;
let Save;
let Stage;
let World;
let Profile;
let RemovedSentences = new Set();
let LastCheckFailed = false;
let LastFailureResult = null;
let TransitionBusy = false;
let MultiplayerSocket = null;
let MultiplayerState = null;
let RoomCode = "";
let GameChatUnreadCount = 0;
let NextStageOverride = "";
let MultiplayerLeaveBusy = false;
let LevelLeaveBusy = false;
let GamePaused = false;
let GamePauseReason = "";
const LevelLeaveReminderKey = "StoryRewriteSkipLevelLeaveWarningV1";

window.addEventListener("DOMContentLoaded", InitDialogPage, { once: true });

let StageEntryPromise = Promise.resolve(true);

async function InitDialogPage() {
    try {
        const Params = new URLSearchParams(window.location.search);
        RoomCode = String(Params.get("room") || "").trim().toUpperCase();
        // Manual/single-player HUD gets its own glow treatment; multiplayer is unchanged.
        document.body.classList.toggle("ManualStoryGame", !RoomCode);

        Data = await LoadStoryData();

        const CachedSaveData = typeof GetLastKnownServerSave === "function"
            ? GetLastKnownServerSave()
            : null;
        Save = NormalizeSave(
            Data,
            CachedSaveData || DefaultSave(Data)
        );

        const StageId = Params.get("stage") || Save.currentStage;
        Stage = Data.stages[StageId];

        if (!Stage) {
            window.location.href = "levels.html";
            return;
        }

        World = GetWorld(Data, Stage.worldId);

        ApplyStoryCosmetic(Save);
        StoryAudio.Configure(Save.settings);
        StoryAudio.PlayMusic(World.theme || "menu");
        BindActions();
        RenderStage();

        const CheckButton = document.getElementById("CheckButton");
        const Status = document.getElementById("StatusText");

        if (!RoomCode) {
            CheckButton.disabled = true;
            Status.className = "StatusText";
            Status.textContent = "Opening this page…";

            StageEntryPromise = EnterServerStage(Stage.id)
                .then(EntrySave => {
                    Save = NormalizeSave(Data, EntrySave);
                    ApplyStoryCosmetic(Save);
                    StoryAudio.Configure(Save.settings);
                    StoryAudio.PlayMusic(World.theme || "menu");
                    RenderLives();
                    CheckButton.disabled = false;
                    Status.className = "StatusText";
                    Status.textContent = "Rewrite the page, then check whether the objective and survival rule both hold.";
                    return Save;
                })
                .catch(Error => {
                    CheckButton.disabled = true;
                    Status.className = "StatusText Bad";
                    Status.textContent = Error?.status === 403
                        ? "This level is locked on the server. Return to the chapter map."
                        : "Could not open this level: " + (Error?.message || "server unavailable");
                    return null;
                });
        } else {
            StageEntryPromise = RequireAccount()
                .then(ProfileResult => {
                    Profile = ProfileResult.profile;
                    StartMultiplayer();
                    return Save;
                })
                .catch(Error => {
                    const Message = Error?.message || "Could not authenticate this multiplayer session.";
                    document.getElementById("GameRoot").innerHTML =
                        '<div class="Panel" style="padding:28px">' + EscapeText(Message) + '</div>';
                    return null;
                });
        }

        let ResumeFromContinue = false;
        try {
            ResumeFromContinue = sessionStorage.getItem("StoryRewriteResumeContinueV1") === "1";
            if (ResumeFromContinue) sessionStorage.removeItem("StoryRewriteResumeContinueV1");
        } catch {}

        if (RoomCode || ResumeFromContinue) {
            SetGamePaused(false);
        }
    } catch (Error) {
        document.getElementById("GameRoot").innerHTML =
            '<div class="Panel" style="padding:28px">' + EscapeText(Error.message) + '</div>';
    }
}

function IsGameplayPauseEligible() {
    if (RoomCode || !Stage) return false;
    if (document.getElementById("CompleteOverlay")?.classList.contains("Show")) return false;
    if (document.getElementById("GameOverOverlay")?.classList.contains("Show")) return false;
    if (document.getElementById("TbcOverlay")?.classList.contains("Show")) return false;
    return true;
}

function RenderGamePauseState() {
    const Overlay = document.getElementById("PauseOverlay");
    const ResumeButton = document.getElementById("ResumeGameButton");
    const PauseGlyph = document.querySelector(".PauseGlyph svg");

    if (PauseGlyph) {
        PauseGlyph.innerHTML = GamePaused
            ? '<path d="M9 6.5 22 16 9 25.5V6.5Z"></path>'
            : '<rect x="7" y="6.5" width="4.5" height="19" rx="1.5"></rect><rect x="16.5" y="6.5" width="4.5" height="19" rx="1.5"></rect>';
    }

    if (Overlay) {
        Overlay.classList.toggle("IsOpen", GamePaused && !RoomCode);
        Overlay.setAttribute("aria-hidden", GamePaused && !RoomCode ? "false" : "true");
    }

    const ParentShellEvent = {
        paused: GamePaused && !RoomCode
    };

    try {
        if (window.parent !== window) {
            window.parent.dispatchEvent(new window.parent.CustomEvent("StoryShellPauseState", {
                detail: ParentShellEvent
            }));
        }
    } catch {}

    if (ResumeButton && GamePaused) {
        requestAnimationFrame(() => ResumeButton.focus());
    }
}

function SetGamePaused(Paused, Reason = "manual") {
    if (RoomCode) return;

    const NextPaused = Boolean(Paused);
    if (NextPaused === GamePaused) {
        RenderGamePauseState();
        return;
    }

    GamePaused = NextPaused;
    GamePauseReason = NextPaused ? String(Reason || "manual") : "";

    window.dispatchEvent(new CustomEvent("StoryGamePauseChange", {
        detail: {
            paused: GamePaused,
            reason: GamePauseReason
        }
    }));

    if (GamePaused) {
        if (GamePauseReason !== "navigation") {
            StoryAudio?.PauseForGameplay?.();
        }
    } else {
        StoryAudio?.ResumeForGameplay?.();
    }

    RenderGamePauseState();
}

function ToggleGamePaused() {
    if (!IsGameplayPauseEligible()) return;
    SetGamePaused(!GamePaused, "manual");
}

window.addEventListener("StoryShellPauseToggle", ToggleGamePaused);

window.addEventListener("StoryShellResumeGameplay", () => {
    if (!RoomCode && Stage && IsGameplayPauseEligible()) {
        SetGamePaused(false, "continue");
    }
});

window.addEventListener("StoryShellDeactivate", () => {
    if (!RoomCode && Stage && !GamePaused) {
        SetGamePaused(true, "navigation");
    }
});

window.addEventListener("StoryShellActivate", () => {
    if (!RoomCode && Stage) {
        RenderGamePauseState();
    }
});

document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
        if (IsGameplayPauseEligible()) SetGamePaused(true, "inactive");
    }
});


async function LeaveMultiplayerStoryToLobby() {
    if (MultiplayerLeaveBusy) return;

    const Confirmed = typeof StoryConfirm === "function"
        ? await StoryConfirm({
            title: "Leave the story?",
            message: "You will leave this multiplayer room and return to the multiplayer lobby.",
            confirmText: "Leave to Lobby",
            cancelText: "Stay",
            danger: true
        })
        : window.confirm("Leave this multiplayer room?");

    if (!Confirmed) return;
    MultiplayerLeaveBusy = true;

    const TopButton = document.getElementById("MultiplayerStoryLeaveButton");
    if (TopButton) {
        TopButton.disabled = true;
        TopButton.textContent = "Leaving...";
    }

    try {
        if (MultiplayerSocket?.connected) {
            await new Promise(Resolve => {
                let Finished = false;
                const Finish = () => {
                    if (Finished) return;
                    Finished = true;
                    Resolve();
                };
                const Timeout = setTimeout(Finish, 5000);
                MultiplayerSocket.emit("room:leave", {}, () => {
                    clearTimeout(Timeout);
                    Finish();
                });
            });
        }
    } finally {
        MultiplayerSocket?.disconnect();
        window.location.href = "multiplayer.html";
    }
}

async function RequestLeaveCurrentLevel(TargetPage = "levels.html", Trigger = null) {
    if (RoomCode) {
        await LeaveMultiplayerStoryToLobby();
        return;
    }

    if (LevelLeaveBusy) return;
    LevelLeaveBusy = true;

    const Shell = typeof GetPersistentStoryShell === "function"
        ? GetPersistentStoryShell()
        : null;

    try {
        const Confirmed = typeof StoryConfirm === "function"
            ? await StoryConfirm({
                title: "Leave this level?",
                message: "Your remaining threat-timer time will be saved. Return to this level to continue where you left off.",
                confirmText: "Leave Level",
                cancelText: "Stay",
                danger: true,
                rememberKey: LevelLeaveReminderKey,
                rememberLabel: "Do not remind me again"
            })
            : window.confirm("Leave this level? Your current progress on this level will be lost.");

        if (!Confirmed) return;

        window.StorySaveRemainingDangerTimeV12?.();

        if (Shell?.Back) {
            if (typeof StoryBeginNavigation === "function" && !StoryBeginNavigation(Trigger)) return;
            Shell.Back(TargetPage);
            return;
        }

        if (typeof StoryNavigate === "function") {
            StoryNavigate(TargetPage, Trigger);
            return;
        }

        window.location.href = TargetPage;
    } finally {
        LevelLeaveBusy = false;
    }
}

function BindActions() {
    document.getElementById("ResumeGameButton")?.addEventListener("click", () => SetGamePaused(false, "manual"));
    document.getElementById("CheckButton").addEventListener("click", CheckStage);
    document.getElementById("RestoreButton").addEventListener("click", RestoreStage);
    document.getElementById("BackButton").addEventListener("click", Event => RequestLeaveCurrentLevel("levels.html", Event.currentTarget));
    document.getElementById("NextButton").addEventListener("click", NextStage);
    document.getElementById("ReplayButton").addEventListener("click", ReplayStage);
    document.getElementById("CompleteSelectButton").addEventListener("click", ReturnToSelectWithTrail);
    document.getElementById("TbcSelectButton").addEventListener("click", Event => StoryNavigate("levels.html", Event.currentTarget));
    document.getElementById("GameOverMapButton").addEventListener("click", Event => StoryNavigate(RoomCode ? "multiplayer.html" : "levels.html", Event.currentTarget));
    document.getElementById("GameChatForm").addEventListener("submit", SendGameChat);
    document.getElementById("ToggleGameChatButton").addEventListener("click", ToggleGameChat);
}

function RenderStage() {
    if (typeof EnsureStoryFeatureUiV12 === "function") EnsureStoryFeatureUiV12();
    document.title = `${Stage.name} — Story Rewrite`;
    document.getElementById("ChapterLabel").textContent = `World ${World.number} · Level ${Stage.levelNumber}`;
    document.getElementById("BookDifficulty").textContent = Stage.difficulty;
    document.getElementById("LevelTitle").textContent = Stage.name;
    document.getElementById("SidebarTitle").textContent = `Level ${Stage.levelNumber} — ${Stage.name}`;
    document.getElementById("WorldName").textContent = World.name;
    document.getElementById("GameDifficulty").textContent = Stage.difficulty;
    document.getElementById("ObjectiveText").textContent = Stage.objective;
    document.getElementById("ThreatText").textContent = Stage.threat;
    document.getElementById("SurvivalText").textContent = Stage.survivalRule;
    document.getElementById("HintText").textContent = Stage.hint;
    document.getElementById("ParCount").textContent = Stage.par;
    document.getElementById("EraseHint").textContent = RoomCode
        ? "Vote on sentences with your group. A sentence is crossed out when a majority agrees."
        : "Click a sentence to cross it out. Click it again to restore it. When you are ready, check survival.";

    RenderSentences();
    RenderLives();
    RenderIllustration();
    RenderRemainingStory();

    if (typeof RenderStoryBranchUiV12 === "function") RenderStoryBranchUiV12();
    if (typeof RenderTeamClueV12 === "function") RenderTeamClueV12();
    if (RoomCode) {
        if (typeof RefreshStoryDangerUiV12 === "function") RefreshStoryDangerUiV12();
        if (typeof EnsureStoryDangerLoopV12 === "function") EnsureStoryDangerLoopV12();
    } else if (typeof StartSingleStoryDangerV12 === "function") {
        StartSingleStoryDangerV12();
    }
}

function RenderSentences() {
    const SentenceList = document.getElementById("SentenceList");
    if (!SentenceList || !Stage) return;

    const Existing = new Map(
        Array.from(SentenceList.children)
            .filter(Button => Button.dataset.sentenceIndex !== undefined)
            .map(Button => [Button.dataset.sentenceIndex, Button])
    );

    Stage.sentences.forEach((Text, Index) => {
        const Key = String(Index);
        let Button = Existing.get(Key);
        if (Button) Existing.delete(Key);
        else {
            Button = document.createElement("button");
            Button.type = "button";
            Button.dataset.sentenceIndex = Key;
            Button.addEventListener("click", () => ToggleSentence(Index));
        }

        const ClassName = `Sentence NumberedSentence ${RemovedSentences.has(Index) ? "Crossed" : ""}`;
        if (Button.className !== ClassName) Button.className = ClassName;
        Button.dataset.option = String(Index + 1);

        let NumberBadge = Button.querySelector(".SentenceOptionNumber");
        if (!NumberBadge) {
            NumberBadge = document.createElement("span");
            NumberBadge.className = "SentenceOptionNumber";
            Button.insertBefore(NumberBadge, Button.firstChild);
        }
        SetTextIfChanged(NumberBadge, String(Index + 1));

        let Content = Button.querySelector(".SentenceOptionContent");
        if (!Content) {
            Content = document.createElement("span");
            Content.className = "SentenceOptionContent";
            Button.appendChild(Content);
        }

        let TextNode = Content.querySelector(".SentenceOptionText");
        if (!TextNode) {
            TextNode = document.createElement("span");
            TextNode.className = "SentenceOptionText";
            Content.insertBefore(TextNode, Content.firstChild);
        }
        SetTextIfChanged(TextNode, Text);

        let VoteMeta = Content.querySelector(".SentenceVoteMeta");
        if (RoomCode) {
            if (!VoteMeta) {
                VoteMeta = document.createElement("span");
                VoteMeta.className = "SentenceVoteMeta";
                Content.appendChild(VoteMeta);
            }

            let VoteCount = VoteMeta.querySelector(".VoteCount");
            if (!VoteCount) {
                VoteCount = document.createElement("span");
                VoteCount.className = "VoteCount";
                VoteMeta.appendChild(VoteCount);
            }
            const VoteText = `${Number(MultiplayerState?.votes?.[Index] || 0)}/${MultiplayerState?.voteThreshold || 1}`;
            SetTextIfChanged(VoteCount, VoteText);

            let Voters = VoteMeta.querySelector(".SentenceVoters");
            if (!Voters) {
                Voters = document.createElement("span");
                Voters.className = "SentenceVoters";
                VoteMeta.appendChild(Voters);
            }
            const VoteUsers = Array.isArray(MultiplayerState?.voteUsers?.[Index])
                ? MultiplayerState.voteUsers[Index]
                : [];
            SetTextIfChanged(Voters, VoteUsers.length ? VoteUsers.join(", ") : "No votes yet");
        } else if (VoteMeta) {
            VoteMeta.remove();
        }

        const CurrentAtIndex = SentenceList.children[Index] || null;
        if (CurrentAtIndex !== Button) SentenceList.insertBefore(Button, CurrentAtIndex);
    });

    for (const Button of Existing.values()) Button.remove();

    const CrossedCount = document.getElementById("CrossedCount");
    if (CrossedCount && CrossedCount.textContent !== String(RemovedSentences.size)) {
        CrossedCount.textContent = String(RemovedSentences.size);
    }

    if (typeof RenderStoryPowerUiV12 === "function") RenderStoryPowerUiV12();
}
function ToggleSentence(Index) {
    LastCheckFailed = false;
    LastFailureResult = null;
    document.getElementById("Aftermath").classList.add("Hidden");

    if (RoomCode) {
        if (!MultiplayerSocket) return;
        MultiplayerSocket.emit("game:vote", { index: Index });
        return;
    }

    if (RemovedSentences.has(Index)) {
        RemovedSentences.delete(Index);
        StoryAudio.PlaySound("restore");
    } else {
        RemovedSentences.add(Index);
        StoryAudio.PlaySound("cross");
    }

    document.getElementById("StatusText").className = "StatusText";
    document.getElementById("StatusText").textContent = "The story changed. Check survival when you think the route is safe.";
    RenderSentences();
    RenderIllustration();
    RenderRemainingStory();
}

function RenderRemainingStory() {
    const Caption = document.getElementById("SceneCaption");
    if (!Caption) return;

    const Remaining = Stage.sentences
        .map((Text, Index) => ({ Text, Index, Key: String(Index) }))
        .filter(Line => !RemovedSentences.has(Line.Index));
    const Lines = Remaining.length
        ? Remaining
        : [{ Text: "Nothing remains on the page.", Index: -1, Key: "empty" }];

    const Existing = new Map(
        Array.from(Caption.children)
            .filter(Element => Element.dataset.sentenceIndex !== undefined)
            .map(Element => [Element.dataset.sentenceIndex, Element])
    );

    Lines.forEach((Line, Index) => {
        let Element = Existing.get(Line.Key);
        if (Element) Existing.delete(Line.Key);
        else {
            Element = document.createElement("div");
            Element.className = "RemainingLine";
            Element.dataset.sentenceIndex = Line.Key;
        }

        if (Element.textContent !== Line.Text) Element.textContent = Line.Text;
        const CurrentAtIndex = Caption.children[Index] || null;
        if (CurrentAtIndex !== Element) Caption.insertBefore(Element, CurrentAtIndex);
    });

    for (const Element of Existing.values()) Element.remove();
}

function RenderLives() {
    EnsureStoryLifeHeartVisuals();
    const Lives = RoomCode ? Number(MultiplayerState?.lives ?? 3) : Number(Save?.lives ?? 3);
    const MaxLives = Math.max(0, Number(RoomCode ? MultiplayerState?.maxLives ?? 3 : Save?.maxLives ?? 3));
    const LivesLabel = document.getElementById("LivesLabel");
    if (LivesLabel) {
        const Label = RoomCode ? "Team lives" : "Lives";
        if (LivesLabel.textContent !== Label) LivesLabel.textContent = Label;
    }

    const Container = document.getElementById("LivesHearts");
    if (!Container) return;

    while (Container.children.length > MaxLives) Container.lastElementChild?.remove();

    const HeartPath = "M12 20.7 3.5 12.8C.9 10.4 1.1 6.5 3.9 4.5c2.45-1.77 5.73-1.32 8.1.86 2.37-2.18 5.65-2.63 8.1-.86 2.8 2 3 5.9.4 8.3L12 20.7Z";

    for (let Index = 0; Index < MaxLives; Index += 1) {
        const Active = Index < Lives;
        const Heart = Container.children[Index] || document.createElement("span");

        if (!Heart.isConnected) {
            Heart.setAttribute("aria-hidden", "true");
            Heart.innerHTML = `<svg viewBox="0 0 24 24" focusable="false" aria-hidden="true"><path d="${HeartPath}"></path></svg>`;
            Container.appendChild(Heart);
        }

        const ClassName = `LifeHeart ${Active ? "StoryHeartActive" : "StoryHeartEmpty Empty"}`;
        if (Heart.className !== ClassName) Heart.className = ClassName;

        const Color = Active ? "#ff1738" : "#6d625d";
        if (Heart.style.getPropertyValue("color") !== Color) {
            Heart.style.setProperty("color", Color, "important");
        }

        const Animation = Active
            ? "LifeHeartBeat .86s cubic-bezier(.34,1.56,.64,1) infinite"
            : "none";
        if (Heart.style.getPropertyValue("animation") !== Animation) {
            Heart.style.setProperty("animation", Animation, "important");
        }
        if (Heart.style.getPropertyValue("transform-origin") !== "center") {
            Heart.style.setProperty("transform-origin", "center", "important");
        }
        const WillChange = Active ? "transform, filter" : "auto";
        if (Heart.style.getPropertyValue("will-change") !== WillChange) {
            Heart.style.setProperty("will-change", WillChange, "important");
        }

        const Path = Heart.querySelector("path");
        if (Path) {
            if (Path.style.getPropertyValue("fill") !== Color) Path.style.setProperty("fill", Color, "important");
            if (Path.style.getPropertyValue("color") !== Color) Path.style.setProperty("color", Color, "important");
        }
    }
    if (typeof SyncReviveUi === "function") SyncReviveUi();
}

function GetSceneMessage(Mode) {
    if (Mode === "failure") return LastFailureResult?.timedOut
        ? String(LastFailureResult.deathDetails || Stage.aftermath)
        : Stage.aftermath;
    if (Mode === "chapter") return World.chapterEnding;
    if (RemovedSentences.size === 0) return "The original account is still intact. The danger has not been rewritten yet.";
    if (RemovedSentences.size === 1) return "One event has been removed. The route is changing, but survival has not been checked.";
    return `${RemovedSentences.size} events have been removed. The rewritten route is waiting for a survival check.`;
}

function GetSceneStateLabel(Mode) {
    if (Mode === "failure") return "BAD OUTCOME";
    if (Mode === "chapter") return "CHAPTER CLEARED";
    return "STORY IN PLAY";
}

function BuildSceneEyes() {
    if (World.theme !== "fromville") return "";
    return `<div class="SceneEyes"><i></i><i></i><i></i></div>`;
}

function BuildSceneVisual(Mode = "active") {
    const Theme = EscapeText(World.theme || Stage.theme || "fromville");
    const StateClass = Mode === "failure" ? "SceneMode-failure" : Mode === "chapter" ? "SceneMode-chapter" : "SceneMode-active";
    const Kicker = Mode === "chapter" ? `WORLD ${World.number} COMPLETE` : `WORLD ${World.number} · LEVEL ${Stage.levelNumber}`;
    const Title = Mode === "chapter" ? World.name : Stage.name;
    const FooterRight = Mode === "failure" ? "SURVIVAL FAILED" : Mode === "chapter" ? "ROUTE OPEN" : `${RemovedSentences.size} CROSSED OUT`;

    return `
        <div class="GameScene SceneTheme-${Theme} ${StateClass}">
            <div class="SceneAtmosphere"></div>
            ${BuildSceneEyes()}
            <div class="SceneHudTop"><span>${EscapeText(Kicker)}</span><span class="SceneStateBadge">${GetSceneStateLabel(Mode)}</span></div>
            <div class="SceneFocus"><div class="SceneChapter">${EscapeText(World.shortName || World.name)}</div><h3>${EscapeText(Title)}</h3><p>${EscapeText(GetSceneMessage(Mode))}</p></div>
            <div class="SceneHudBottom"><span>${EscapeText(World.shortName || World.name)}</span><span>${EscapeText(FooterRight)}</span></div>
        </div>
    `;
}

function SetTextIfChanged(Element, Value) {
    const Text = String(Value ?? "");
    if (Element && Element.textContent !== Text) Element.textContent = Text;
}

function UpdateSceneVisual(Scene, Mode = "active") {
    if (!Scene) return;
    const Theme = EscapeText(World.theme || Stage.theme || "fromville");
    const StateClass = Mode === "failure"
        ? "SceneMode-failure"
        : Mode === "chapter" ? "SceneMode-chapter" : "SceneMode-active";
    const SceneClass = "GameScene SceneTheme-" + Theme + " " + StateClass;
    if (Scene.className !== SceneClass) Scene.className = SceneClass;

    const IsChapter = Mode === "chapter";
    const Kicker = IsChapter
        ? "WORLD " + World.number + " COMPLETE"
        : "WORLD " + World.number + " · LEVEL " + Stage.levelNumber;
    const Title = IsChapter ? World.name : Stage.name;
    const FooterRight = IsChapter
        ? "ROUTE OPEN"
        : Mode === "failure" ? "SURVIVAL FAILED" : RemovedSentences.size + " CROSSED OUT";
    const Top = Scene.querySelector(".SceneHudTop");
    const Focus = Scene.querySelector(".SceneFocus");
    const Bottom = Scene.querySelector(".SceneHudBottom");

    SetTextIfChanged(Top?.children[0], Kicker);
    SetTextIfChanged(Top?.querySelector(".SceneStateBadge"), GetSceneStateLabel(Mode));
    SetTextIfChanged(Scene.querySelector(".SceneChapter"), World.shortName || World.name);
    SetTextIfChanged(Focus?.querySelector("h3"), Title);
    SetTextIfChanged(Focus?.querySelector("p"), GetSceneMessage(Mode));
    SetTextIfChanged(Bottom?.children[0], World.shortName || World.name);
    SetTextIfChanged(Bottom?.children[1], FooterRight);
}

function RenderIllustration() {
    const Container = document.getElementById("Illustration");
    if (!Container) return;

    const Mode = LastCheckFailed ? "failure" : "active";
    let Scene = Container.querySelector(".GameScene");
    if (!Scene) {
        Container.innerHTML = BuildSceneVisual(Mode);
        Scene = Container.querySelector(".GameScene");
    }
    UpdateSceneVisual(Scene, Mode);
}

function RenderChapterEndingScene() {
    const Container = document.getElementById("ChapterArt");
    if (!Container) return;

    let Scene = Container.querySelector(".GameScene");
    if (!Scene) {
        // Build this illustration once. Later chapter completions update its
        // text/theme in place so its native gradient layers stay mounted.
        Container.innerHTML = BuildSceneVisual("chapter");
        Scene = Container.querySelector(".GameScene");
    }
    UpdateSceneVisual(Scene, "chapter");
}

async function CheckStage() {
    const Status = document.getElementById("StatusText");

    if (!RoomCode) {
        const ReadySave = await StageEntryPromise;
        if (!ReadySave) return;
    }
    document.getElementById("CheckButton").disabled = true;

    try {
        if (RoomCode) {
            if (!MultiplayerState || MultiplayerState.hostUsername !== Profile.username) {
                Status.className = "StatusText";
                Status.textContent = `Only ${MultiplayerState?.hostUsername || "the host"} can check survival.`;
                return;
            }

            MultiplayerSocket.emit("game:check", {}, Result => {
                if (!Result?.ok) {
                    Status.className = "StatusText Bad";
                    Status.textContent = Result?.error || "Could not check survival.";
                }
            });
            return;
        }

        const Result = await CheckServerStage(Stage.id, [...RemovedSentences]);
        NextStageOverride = Result.nextStage || "";
        Save = NormalizeSave(Data, Result.save);
        ApplyStoryCosmetic(Save);
        RenderLives();

        if (!Result.success) {
            ApplyFailureOutcome(Result);
            return;
        }

        LastCheckFailed = false;

        LastFailureResult = null;
        StoryAudio.PlaySound("success");
        Status.className = "StatusText Good";
        Status.textContent = "The rewritten account satisfies the objective and survival rule.";
        ShowComplete(Result.stars);
    } catch (Error) {
        Status.className = "StatusText Bad";
        Status.textContent = Error.message;
    } finally {
        document.getElementById("CheckButton").disabled = false;
    }
}

function BuildTimeoutSolutionMarkup(Result) {
    const Solution = Array.isArray(Result?.solutionSentences) ? Result.solutionSentences : [];
    if (!Solution.length) return "";
    const Items = Solution.map(Item => {
        const Index = Number(Item?.index);
        const Sentence = String(Item?.sentence || "").trim();
        if (!Number.isInteger(Index) || !Sentence) return "";
        return `<li><strong>Sentence ${Index + 1}:</strong> ${EscapeText(Sentence)}</li>`;
    }).filter(Boolean).join("");
    if (!Items) return "";
    return `<div class="TimeoutSolution"><strong>Winning rewrite — events that should have been removed</strong><ol>${Items}</ol></div>`;
}

function ApplyFailureOutcome(Result) {
    const TimedOut = Boolean(Result?.timedOut);
    const LivesRemaining = Number(
        Result?.lives ?? (RoomCode ? MultiplayerState?.lives : Save?.lives) ?? 0
    );
    const IsGameOver = Number.isFinite(LivesRemaining) && LivesRemaining <= 0;
    LastCheckFailed = true;
    LastFailureResult = Result;
    StoryAudio.PlaySound(TimedOut ? "fail" : (IsGameOver ? "life" : "fail"));
    StoryAudio.PlayMusic("danger");

    const FailureReason = TimedOut
        ? String(Result?.deathDetails || "The threat reached you when the timer expired.")
        : String(Result?.reason || "The rewrite failed.");

    const Status = document.getElementById("StatusText");
    Status.className = "StatusText Bad";
    Status.textContent = TimedOut
        ? `${IsGameOver ? "You died." : "The timer expired. One heart lost."} ${FailureReason}`
        : `${FailureReason} Life lost.`;

    const Aftermath = document.getElementById("Aftermath");
    Aftermath.classList.remove("Hidden");
    Aftermath.innerHTML = TimedOut
        ? `<strong>${IsGameOver ? "Death" : "Life lost"}</strong>${EscapeText(FailureReason)}${BuildTimeoutSolutionMarkup(Result)}`
        : `<strong>Bad outcome</strong>${EscapeText(Result.aftermath)}`;
    RenderIllustration();
    RenderLives();
    ShakeBook();

    if (IsGameOver) {
        document.getElementById("GameOverText").textContent = TimedOut
            ? `${FailureReason} All hearts are gone. Revive restores full hearts and keeps your current choices and saved progress.`
            : `${FailureReason} ${Result.aftermath} All hearts are gone. Revive restores full hearts and keeps your current choices and saved progress.`;
        document.getElementById("GameOverOverlay").classList.add("Show");
    }
}
function ShakeBook() {
    document.getElementById("Book").animate([
        { transform: "translateX(0)" },
        { transform: "translateX(-7px)" },
        { transform: "translateX(7px)" },
        { transform: "translateX(-4px)" },
        { transform: "translateX(0)" }
    ], { duration: 330, easing: "ease" });
}

function RestoreStage() {
    if (RoomCode) {
        document.getElementById("StatusText").className = "StatusText";
        document.getElementById("StatusText").textContent = "In multiplayer, remove votes by clicking the voted sentences again.";
        return;
    }

    RemovedSentences.clear();
    LastCheckFailed = false;
    LastFailureResult = null;
    StoryAudio.PlaySound("restore");
    document.getElementById("Aftermath").classList.add("Hidden");
    document.getElementById("StatusText").className = "StatusText";
    document.getElementById("StatusText").textContent = "The whole page has been restored.";
    StoryAudio.PlayMusic(World.theme || "menu");
    RenderStage();
}

function ShowComplete(Stars) {
    document.getElementById("CompleteDifficulty").textContent = Stage.difficulty;
    document.getElementById("CompleteText").textContent = `${World.name} · ${Stage.name}`;
    document.getElementById("StarRow").textContent = `${"★".repeat(Stars)}${"☆".repeat(3 - Stars)}`;
    const NextStageId = NextStageOverride || Stage.nextStage;
    document.getElementById("NextButton").textContent = Stage.isChapterEnd ? (NextStageId ? "Finish Chapter" : "Finish Final Chapter") : "Next Level";
    document.getElementById("CompleteOverlay").classList.add("Show");
}

async function ShowTrail(TargetStageId, SelectOnly = false) {
    if (TransitionBusy) return false;
    TransitionBusy = true;
    const Overlay = document.getElementById("TravelOverlay");
    const Target = TargetStageId ? Data.stages[TargetStageId] : null;

    document.getElementById("TravelTitle").textContent = SelectOnly ? "Returning to the chapter map..." : Target ? `Opening Level ${Target.levelNumber}...` : "Following the final route...";
    document.getElementById("TravelCaption").textContent = SelectOnly ? "The current page closes." : Target ? Target.name : "There are no recovered pages beyond this point.";
    document.getElementById("TravelTarget").textContent = SelectOnly ? "☰" : Target ? Target.levelNumber : "?";

    // Let the browser complete the hidden state before showing the overlay again.
    // This restarts the CSS animation without forcing a synchronous layout/reflow.
    Overlay.classList.remove("Show");
    await new Promise(Resolve => requestAnimationFrame(Resolve));
    Overlay.classList.add("Show");
    await Delay(1500);
    Overlay.classList.remove("Show");
    TransitionBusy = false;
    return true;
}

async function ShowChapterComplete() {
    const Overlay = document.getElementById("ChapterOverlay");
    document.getElementById("ChapterTitle").textContent = World.name;
    document.getElementById("ChapterText").textContent = World.chapterEnding;
    RenderChapterEndingScene();
    Overlay.classList.add("Show");
    await Delay(2500);
    Overlay.classList.remove("Show");
}

async function NextStage(Event) {
    if (TransitionBusy) return;

    if (RoomCode) {
        if (MultiplayerState?.hostUsername !== Profile.username) {
            document.getElementById("CompleteText").textContent = `Waiting for ${MultiplayerState?.hostUsername || "the host"} to continue...`;
            return;
        }
        document.getElementById("CompleteOverlay").classList.remove("Show");
        MultiplayerSocket.emit("game:next");
        return;
    }

    const NextButton = Event?.currentTarget || document.getElementById("NextButton");
    if (typeof StoryLockNavigationButton === "function" && !StoryLockNavigationButton(NextButton)) return;
    document.getElementById("CompleteOverlay").classList.remove("Show");
    const NextStageId = NextStageOverride || Stage.nextStage;

    if (Stage.isChapterEnd) {
        await ShowChapterComplete();
        if (!NextStageId) {
            document.getElementById("TbcOverlay").classList.add("Show");
            window.StoryClearNavigationLock?.();
            return;
        }
        const Next = Data.stages[NextStageId];
        const Traveled = await ShowTrail(NextStageId, false);
        if (Traveled) {
            StoryNavigate(`levels.html?unlock=${encodeURIComponent(Next.worldId)}&autostart=${encodeURIComponent(NextStageId)}`, NextButton);
        } else {
            window.StoryClearNavigationLock?.();
        }
        return;
    }

    if (!NextStageId) {
        document.getElementById("TbcOverlay").classList.add("Show");
        window.StoryClearNavigationLock?.();
        return;
    }

    const Traveled = await ShowTrail(NextStageId, false);
    if (Traveled) {
        StoryNavigate(`dialog.html?stage=${encodeURIComponent(NextStageId)}`, NextButton);
    } else {
        window.StoryClearNavigationLock?.();
    }
}

async function ReturnToSelectWithTrail(Event) {
    const Trigger = Event?.currentTarget || document.getElementById("CompleteSelectButton");
    if (typeof StoryLockNavigationButton === "function" && !StoryLockNavigationButton(Trigger)) return;

    if (RoomCode) {
        StoryNavigate("multiplayer.html", Trigger);
        return;
    }
    const Traveled = await ShowTrail(null, true);
    if (Traveled) StoryNavigate("levels.html", Trigger);
    else window.StoryClearNavigationLock?.();
}

function ReplayStage() {
    if (!Stage) return;

    if (RoomCode) {
        const Status = document.getElementById("StatusText");
        if (MultiplayerState?.hostUsername !== Profile?.username) {
            if (Status) {
                Status.className = "StatusText";
                Status.textContent = `Waiting for ${MultiplayerState?.hostUsername || "the host"} to replay the level.`;
            }
            return;
        }
        if (!MultiplayerSocket?.connected) {
            if (Status) {
                Status.className = "StatusText Bad";
                Status.textContent = "The multiplayer room is reconnecting. Try replay again when it reconnects.";
            }
            return;
        }
        if (Number(MultiplayerState?.lives || 0) <= 0) {
            if (Status) {
                Status.className = "StatusText Bad";
                Status.textContent = "The team has no lives left. Use an available revive before retrying.";
            }
            return;
        }

        MultiplayerSocket.emit("game:retry");
        return;
    }

    // Recreate all attempt state from the saved stage URL, including timers and
    // injected gameplay controls, instead of relying on a partial in-place reset.
    window.location.reload();
}

function StartMultiplayer() {
    document.getElementById("MultiplayerDock").classList.remove("Hidden");
    document.getElementById("MultiplayerRoomLabel").textContent = `Room ${RoomCode}`;
    SetGameChatCollapsed(true);
    MultiplayerSocket = ConnectStorySocket();

    MultiplayerSocket.on("connect", () => {
        MultiplayerSocket.emit("room:join", { code: RoomCode }, Result => {
            if (!Result?.ok) {
                document.getElementById("StatusText").className = "StatusText Bad";
                document.getElementById("StatusText").textContent = Result?.error || "Could not reconnect to the multiplayer room.";
                return;
            }
            MultiplayerState = Result.state;
            ApplyRoomState(Result.state);
        });
    });

    MultiplayerSocket.on("room:state", ApplyRoomState);
    MultiplayerSocket.on("room:chat", Message => AppendGameChat(Message));
    MultiplayerSocket.on("room:chatError", Payload => {
        document.getElementById("StatusText").className = "StatusText Bad";
        document.getElementById("StatusText").textContent = Payload?.error || "Chat message was blocked.";
    });
    MultiplayerSocket.on("game:outcome", HandleMultiplayerOutcome);
    MultiplayerSocket.on("game:retry", Payload => {
        if (!Payload?.revived) RemovedSentences.clear();
        LastCheckFailed = false;
        LastFailureResult = null;
        document.getElementById("CompleteOverlay").classList.remove("Show");
        document.getElementById("GameOverOverlay")?.classList.remove("Show");
        if (typeof ResetStoryDangerAfterReviveV12 === "function") ResetStoryDangerAfterReviveV12();
        else {
            document.getElementById("Aftermath")?.classList.add("Hidden");
            const Status = document.getElementById("StatusText");
            if (Status) {
                Status.className = "StatusText";
                Status.textContent = "Rewrite the page, then check whether the objective and survival rule both hold.";
            }
        }
        StoryAudio.PlayMusic(World.theme || "menu");
        RenderStage();
    });
    MultiplayerSocket.on("game:stage", Payload => {
        window.location.href = `dialog.html?stage=${encodeURIComponent(Payload.stageId)}&room=${encodeURIComponent(RoomCode)}`;
    });
    MultiplayerSocket.on("game:finished", () => document.getElementById("TbcOverlay").classList.add("Show"));
    MultiplayerSocket.on("connect_error", Error => {
        document.getElementById("StatusText").className = "StatusText Bad";
        document.getElementById("StatusText").textContent = Error.message;
    });
}

function ApplyRoomState(State) {
    const PreviousSelected = RemovedSentences;
    const NextSelected = new Set(State.selectedIndexes || []);
    const SelectionChanged = PreviousSelected.size !== NextSelected.size
        || Array.from(PreviousSelected).some(Index => !NextSelected.has(Index));

    MultiplayerState = State;
    RemovedSentences = NextSelected;

    // Renderers reconcile against existing nodes. A vote or chat update must
    // not tear down the sentence list, animated hearts, story lines, or scene.
    RenderLives();
    RenderSentences();
    if (SelectionChanged) {
        RenderRemainingStory();
        RenderIllustration();
    }

    const VoteLabel = document.getElementById("MultiplayerVoteLabel");
    const VoteText = `Majority ${State.voteThreshold}`;
    SetTextIfChanged(VoteLabel, VoteText);

    const CheckButton = document.getElementById("CheckButton");
    const IsHost = State.hostUsername === Profile.username;
    SetTextIfChanged(CheckButton, IsHost ? "Check Team Survival" : `Host ${State.hostUsername} Checks`);
    if (CheckButton && CheckButton.disabled !== !IsHost) CheckButton.disabled = !IsHost;

    const Chat = document.getElementById("GameChatMessages");
    if (Chat && Chat.childElementCount === 0 && State.messages) {
        for (const Message of State.messages) AppendGameChat(Message, false);
        Chat.scrollTop = Chat.scrollHeight;
    }

    if (typeof RenderStoryBranchUiV12 === "function") RenderStoryBranchUiV12();
    if (typeof RenderTeamClueV12 === "function") RenderTeamClueV12();
    if (typeof RefreshStoryDangerUiV12 === "function") RefreshStoryDangerUiV12();
    if (typeof EnsureStoryDangerLoopV12 === "function") EnsureStoryDangerLoopV12();
}

function HandleMultiplayerOutcome(Result) {
    RenderLives();
    if (!Result.success) {
        ApplyFailureOutcome(Result);
        return;
    }

    LastCheckFailed = false;

    LastFailureResult = null;
    NextStageOverride = Result.nextStage || "";
    StoryAudio.PlaySound("success");
    document.getElementById("StatusText").className = "StatusText Good";
    document.getElementById("StatusText").textContent = "The team rewrite survived.";
    ShowComplete(Result.stars);
}

function SendGameChat(Event) {
    Event.preventDefault();
    if (!MultiplayerSocket?.connected) return;
    const Input = document.getElementById("GameChatInput");
    const Text = Input.value.trim();
    if (!Text) return;
    if (Text.length > 180) {
        document.getElementById("StatusText").className = "StatusText Bad";
        document.getElementById("StatusText").textContent = "Messages are limited to 180 characters.";
        return;
    }
    MultiplayerSocket.emit("room:chat", { text: Text });
    Input.value = "";
}

function MaskChatForDisplayV19(Value) {
    const Filter = globalThis.StoryRewriteChatFilter;
    return Filter && typeof Filter.mask === "function"
        ? Filter.mask(Value)
        : String(Value ?? "");
}

function AppendGameChat(Message, Scroll = true) {
    const Container = document.getElementById("GameChatMessages");
    if (!Container) return;

    const Element = document.createElement("div");
    Element.className = "ChatMessage";
    const Strong = document.createElement("strong");
    Strong.textContent = `${Message.username}: `;
    Element.appendChild(Strong);
    Element.style.whiteSpace = "pre-wrap";
    Element.appendChild(document.createTextNode(MaskChatForDisplayV19(Message.text || "")));
    Container.appendChild(Element);

    while (Container.childElementCount > 100) {
        Container.firstElementChild.remove();
    }

    if (Scroll) {
        StoryAudio.PlaySound("message", { username: Message.username, accountUsername: Profile?.username });
        Container.scrollTop = Container.scrollHeight;

        const Dock = document.getElementById("MultiplayerDock");
        if (Dock.classList.contains("IsCollapsed") && Message.username !== Profile?.username) {
            GameChatUnreadCount += 1;
            UpdateGameChatUnread();
        }
    }
}

function ToggleGameChat() {
    const Dock = document.getElementById("MultiplayerDock");
    SetGameChatCollapsed(!Dock.classList.contains("IsCollapsed"));
}

function SetGameChatCollapsed(Collapsed) {
    const Dock = document.getElementById("MultiplayerDock");
    const Button = document.getElementById("ToggleGameChatButton");
    Dock.classList.toggle("IsCollapsed", Collapsed);
    Button.setAttribute("aria-expanded", String(!Collapsed));
    Button.setAttribute("aria-label", Collapsed ? "Show chat" : "Hide chat");

    if (!Collapsed) {
        GameChatUnreadCount = 0;
        UpdateGameChatUnread();
        const Messages = document.getElementById("GameChatMessages");
        Messages.scrollTop = Messages.scrollHeight;
    }
}

function UpdateGameChatUnread() {
    const Badge = document.getElementById("GameChatUnread");
    Badge.textContent = String(GameChatUnreadCount);
    Badge.classList.toggle("HasUnread", GameChatUnreadCount > 0);
}
