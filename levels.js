const LevelPageState = {
    Data: null,
    Save: null,
    SelectedWorldId: null,
    SelectedStageId: null,
    AutoStartStageId: null,
    Ready: false,
    RefreshPromise: null,
    RefreshAgain: false
};

window.addEventListener("DOMContentLoaded", InitLevelsPage);
window.addEventListener("StoryShellActivate", () => {
    if (LevelPageState.Ready) void RefreshLevelsProgress();
});

async function InitLevelsPage() {
    const ErrorBox = document.getElementById("PageError");

    try {
        await RequireAccount();
        LevelPageState.Data = await LoadStoryData();
        LevelPageState.Save = await LoadSave(LevelPageState.Data);
        ApplyStoryCosmetic(LevelPageState.Save);
        StoryAudio.Configure(LevelPageState.Save.settings);
        StoryAudio.PlayMusic("menu");

        const Params = new URLSearchParams(window.location.search);
        const RequestedWorldId = Params.get("unlock") || Params.get("world");
        const AutoStartStageId = Params.get("autostart");
        const CurrentStage = LevelPageState.Data.stages[LevelPageState.Save.currentStage];

        if (RequestedWorldId && IsWorldUnlocked(LevelPageState.Save, RequestedWorldId)) {
            LevelPageState.SelectedWorldId = RequestedWorldId;
        } else if (CurrentStage && IsWorldUnlocked(LevelPageState.Save, CurrentStage.worldId)) {
            LevelPageState.SelectedWorldId = CurrentStage.worldId;
        } else {
            LevelPageState.SelectedWorldId = LevelPageState.Data.worlds[0].id;
        }

        if (AutoStartStageId && IsStageUnlocked(LevelPageState.Save, AutoStartStageId)) {
            const AutoStage = LevelPageState.Data.stages[AutoStartStageId];
            LevelPageState.SelectedWorldId = AutoStage.worldId;
            LevelPageState.SelectedStageId = AutoStartStageId;
            LevelPageState.AutoStartStageId = AutoStartStageId;
        } else {
            LevelPageState.SelectedStageId = GetDefaultStageId(LevelPageState.SelectedWorldId);
        }

        RenderLevelsPage();
        LevelPageState.Ready = true;

        if (LevelPageState.AutoStartStageId) {
            const Node = document.querySelector(`[data-stage-node="${CSS.escape(LevelPageState.AutoStartStageId)}"]`);
            if (Node) Node.classList.add("Unlocking");
            await Delay(1450);
            GoStage(LevelPageState.AutoStartStageId);
        }
    } catch (Error) {
        ErrorBox.hidden = false;
        ErrorBox.textContent = Error.message;
    }
}

async function RefreshLevelsProgress() {
    if (!LevelPageState.Ready) return;

    if (LevelPageState.RefreshPromise) {
        // If the map is activated again during an older save read, queue a fresh
        // read instead of letting that possibly stale response be the final render.
        LevelPageState.RefreshAgain = true;
        return LevelPageState.RefreshPromise;
    }

    const Refresh = (async () => {
        do {
            LevelPageState.RefreshAgain = false;
            try {
                const LatestSave = await FetchServerSave();
                if (!LatestSave || !LevelPageState.Data) continue;

                LevelPageState.Save = NormalizeSave(LevelPageState.Data, LatestSave);
                ApplyStoryCosmetic(LevelPageState.Save);

                const CurrentStage = LevelPageState.Data.stages[LevelPageState.Save.currentStage];
                if (CurrentStage && IsWorldUnlocked(LevelPageState.Save, CurrentStage.worldId)) {
                    LevelPageState.SelectedWorldId = CurrentStage.worldId;
                } else if (!IsWorldUnlocked(LevelPageState.Save, LevelPageState.SelectedWorldId)) {
                    LevelPageState.SelectedWorldId = LevelPageState.Data.worlds.find(World =>
                        IsWorldUnlocked(LevelPageState.Save, World.id)
                    )?.id || LevelPageState.Data.worlds[0]?.id;
                }

                LevelPageState.SelectedStageId = GetDefaultStageId(LevelPageState.SelectedWorldId);
                RenderLevelsPage();
            } catch (Error) {
                console.warn("Could not refresh chapter-map progress:", Error);
            }
        } while (LevelPageState.RefreshAgain && LevelPageState.Ready);
    })();

    LevelPageState.RefreshPromise = Refresh;
    try {
        await Refresh;
    } finally {
        if (LevelPageState.RefreshPromise === Refresh) {
            LevelPageState.RefreshPromise = null;
            LevelPageState.RefreshAgain = false;
        }
    }
}
function ApplyChapterMapGradients(Element = document.getElementById("SelectedWorld")) {
    window.GlobalModule?.gradients?.applySurfaces?.(Element || undefined);
}

function GetDefaultStageId(WorldId) {
    return GetChapterFocusStageId(WorldId);
}

function GetChapterFocusStageId(WorldId) {
    const Stages = GetWorldStages(LevelPageState.Data, WorldId);
    const FirstIncomplete = Stages.find(Stage =>
        IsStageUnlocked(LevelPageState.Save, Stage.id)
        && GetStageStars(LevelPageState.Save, Stage.id) === 0
    );
    if (FirstIncomplete) return FirstIncomplete.id;

    const LastUnlocked = [...Stages].reverse().find(Stage => IsStageUnlocked(LevelPageState.Save, Stage.id));
    return LastUnlocked?.id || Stages[0]?.id || null;
}

function RenderLevelsPage() {
    RenderOverviewStats();
    RenderWorldRail();
    RenderSelectedWorld();
}

function RenderOverviewStats() {
    const Container = document.getElementById("OverviewStats");
    const TotalStages = Object.keys(LevelPageState.Data.stages).length;
    const Cleared = ClearedStages(LevelPageState.Save);
    const Stars = TotalStars(LevelPageState.Save);
    const UnlockedWorlds = LevelPageState.Save.unlockedWorlds.length;
    const Values = [
        ["worlds", "Worlds Unlocked", UnlockedWorlds + " / " + LevelPageState.Data.worlds.length],
        ["cleared", "Levels Cleared", Cleared + " / " + TotalStages],
        ["stars", "Stars Recovered", Stars + " / " + TotalStages * 3],
        ["lives", "Lives", LevelPageState.Save.lives + " / " + LevelPageState.Save.maxLives]
    ];
    const RetainedKeys = new Set();

    for (const [Key, Label, Value] of Values) {
        let Card = Container.querySelector('.GameStat[data-stat-key="' + Key + '"]');
        if (!Card) {
            Card = document.createElement("div");
            Card.className = "GameStat";
            Card.dataset.statKey = Key;
            const LabelElement = document.createElement("span");
            LabelElement.className = "GameStatLabel";
            const ValueElement = document.createElement("strong");
            ValueElement.className = "GameStatValue";
            Card.append(LabelElement, ValueElement);
            Container.appendChild(Card);
        }
        SetChapterMapText(Card.querySelector(".GameStatLabel"), Label);
        SetChapterMapText(Card.querySelector(".GameStatValue"), Value);
        RetainedKeys.add(Key);
    }

    for (const Card of Container.querySelectorAll(".GameStat[data-stat-key]")) {
        if (!RetainedKeys.has(Card.dataset.statKey)) Card.remove();
    }
}

function RenderWorldRail() {
    const Rail = document.getElementById("WorldRail");
    const ExistingTabs = new Map(
        Array.from(Rail.querySelectorAll(".WorldTab")).map(Button => [Button.dataset.worldId, Button])
    );
    const RetainedWorldIds = new Set();

    LevelPageState.Data.worlds.forEach((World, Index) => {
        const WorldId = String(World.id);
        const Unlocked = IsWorldUnlocked(LevelPageState.Save, World.id);
        const Active = World.id === LevelPageState.SelectedWorldId;
        const Stages = GetWorldStages(LevelPageState.Data, World.id);
        const Cleared = Stages.filter(Stage => GetStageStars(LevelPageState.Save, Stage.id) > 0).length;
        let Button = ExistingTabs.get(WorldId);

        if (!Button) {
            Button = document.createElement("button");
            Button.type = "button";
            const Number = document.createElement("span");
            Number.className = "WorldTabNumber";
            const Name = document.createElement("span");
            Name.className = "WorldTabName";
            const Progress = document.createElement("span");
            Progress.className = "WorldTabProgress";
            Button.append(Number, Name, Progress);
        }

        const ClassName = "WorldTab" + (Active ? " Active" : "") + (Unlocked ? "" : " Locked");
        if (Button.className !== ClassName) Button.className = ClassName;
        Button.disabled = !Unlocked;
        Button.dataset.worldId = WorldId;

        const SurfaceName = Unlocked
            ? (Active ? "chapter-map-world-tab-active" : "chapter-map-world-tab")
            : "";
        if (SurfaceName) {
            if (Button.dataset.storyGradientSurface !== SurfaceName) {
                Button.dataset.storyGradientSurface = SurfaceName;
            }
        } else {
            Button.removeAttribute("data-story-gradient-surface");
        }

        SetChapterMapText(Button.querySelector(".WorldTabNumber"), "World " + World.number);
        SetChapterMapText(Button.querySelector(".WorldTabName"), World.shortName || World.name);
        SetChapterMapText(Button.querySelector(".WorldTabProgress"),
            Unlocked ? Cleared + "/" + Stages.length + " cleared" : "Locked");

        const CurrentPosition = Rail.children[Index] || null;
        if (CurrentPosition !== Button) Rail.insertBefore(Button, CurrentPosition);
        RetainedWorldIds.add(WorldId);
    });

    for (const [WorldId, Button] of ExistingTabs) {
        if (!RetainedWorldIds.has(WorldId)) Button.remove();
    }

    if (Rail.dataset.chapterWorldEvents !== "1") {
        Rail.addEventListener("click", Event => {
            const Button = Event.target.closest?.(".WorldTab[data-world-id]");
            if (!Button || !Rail.contains(Button) || Button.disabled) return;
            const NextWorldId = Button.dataset.worldId;
            if (!NextWorldId || NextWorldId === LevelPageState.SelectedWorldId) return;

            LevelPageState.SelectedWorldId = NextWorldId;
            LevelPageState.SelectedStageId = GetDefaultStageId(NextWorldId);
            RenderWorldRail();
            RenderSelectedWorld();
        });
        Rail.dataset.chapterWorldEvents = "1";
    }

    ApplyChapterMapGradients(Rail);
}

function RenderSelectedWorld() {
    const Mount = document.getElementById("SelectedWorld");
    const World = GetWorld(LevelPageState.Data, LevelPageState.SelectedWorldId);
    const Stages = GetWorldStages(LevelPageState.Data, World.id);
    const Cleared = Stages.filter(Stage => GetStageStars(LevelPageState.Save, Stage.id) > 0).length;
    const SelectedStage = LevelPageState.Data.stages[LevelPageState.SelectedStageId] || Stages[0];

    if (!SelectedStage) return;

    // Create the gradient-bearing chapter map shell once. Stage selection and
    // progress updates change text/classes on the existing nodes; they never
    // replace the whole panel or its gradient surfaces.
    if (!Mount.querySelector(".ChapterGamePanel")) {
        Mount.innerHTML = `
            <section class="ChapterGamePanel">
                <header class="ChapterGameHeader">
                    <div>
                        <div class="ChapterGameKicker" data-chapter-world-kicker></div>
                        <h2 class="ChapterGameTitle" data-chapter-world-title></h2>
                        <p class="ChapterGameDescription" data-chapter-world-description></p>
                    </div>
                    <div class="ChapterProgressPill" data-chapter-progress></div>
                </header>
                <div class="ChapterMapLayout">
                    <section class="StageMapArea">
                        <div class="StageMapTitle">Chapter Route</div>
                        <div class="StageRoute" data-stage-route>
                            <div class="StageRouteLine StageRouteLineTop" data-story-gradient-surface="chapter-map-route-horizontal"></div>
                            <div class="StageRouteLine StageRouteLineBottom" data-story-gradient-surface="chapter-map-route-horizontal"></div>
                            <div class="RouteTurn" data-story-gradient-surface="chapter-map-route-vertical"></div>
                        </div>
                    </section>
                    <aside class="StageBriefing" id="StageBriefing" data-story-gradient-surface="chapter-map-briefing">
                        <div class="BriefingTop">
                            <div class="BriefingLevel" data-briefing-level></div>
                            <h3 class="BriefingTitle" data-briefing-title></h3>
                            <div class="BriefingBadges">
                                <span class="BriefingBadge Gold" data-briefing-difficulty></span>
                                <span class="BriefingBadge" data-briefing-status></span>
                                <span class="BriefingBadge" data-briefing-par></span>
                            </div>
                        </div>
                        <div class="BriefingSection"><span class="BriefingLabel">Objective</span><p data-briefing-objective></p></div>
                        <div class="BriefingSection"><span class="BriefingLabel">Threat</span><p data-briefing-threat></p></div>
                        <div class="BriefingSection"><span class="BriefingLabel">Must Survive</span><p data-briefing-survival></p></div>
                        <div class="BriefingStars" data-briefing-stars><span>★</span><span>★</span><span>★</span></div>
                        <button class="BriefingPlay" type="button" data-story-gradient-surface="chapter-map-briefing-play"></button>
                    </aside>
                </div>
            </section>
        `;

        if (Mount.dataset.chapterMapEvents !== "1") {
            Mount.addEventListener("click", Event => {
                const StageButton = Event.target.closest?.(".StageNode[data-stage-node]");
                if (StageButton && Mount.contains(StageButton) && !StageButton.disabled) {
                    const NextStageId = StageButton.dataset.stageNode;
                    if (NextStageId && NextStageId !== LevelPageState.SelectedStageId) {
                        LevelPageState.SelectedStageId = NextStageId;
                        RenderSelectedWorld();
                    }
                    return;
                }

                const PlayButton = Event.target.closest?.(".BriefingPlay[data-stage-id]");
                if (PlayButton && Mount.contains(PlayButton) && !PlayButton.disabled) {
                    const StageId = PlayButton.dataset.stageId;
                    if (StageId) StoryNavigate("dialog.html?stage=" + encodeURIComponent(StageId), PlayButton);
                }
            });
            Mount.dataset.chapterMapEvents = "1";
        }
    }

    const Header = Mount.querySelector(".ChapterGameHeader");
    const MapArea = Mount.querySelector(".StageMapArea");
    const Route = Mount.querySelector("[data-stage-route]");
    const Briefing = Mount.querySelector("#StageBriefing");
    if (!Header || !MapArea || !Route || !Briefing) return;

    const WorldTheme = "Theme-" + String(World.theme || "default");
    const HeaderClass = "ChapterGameHeader " + WorldTheme;
    const MapClass = "StageMapArea " + WorldTheme;
    if (Header.className !== HeaderClass) Header.className = HeaderClass;
    if (MapArea.className !== MapClass) MapArea.className = MapClass;
    Header.dataset.worldNumber = String(World.number);

    SetChapterMapText(Header.querySelector("[data-chapter-world-kicker]"), "World " + World.number);
    SetChapterMapText(Header.querySelector("[data-chapter-world-title]"), World.name);
    SetChapterMapText(Header.querySelector("[data-chapter-world-description]"), World.description);
    SetChapterMapText(Header.querySelector("[data-chapter-progress]"), Cleared + " / " + Stages.length + " levels cleared");

    const ExistingNodes = new Map(
        Array.from(Route.querySelectorAll(".StageNodeWrap")).map(Wrap => [
            Wrap.querySelector(".StageNode[data-stage-node]")?.dataset.stageNode || "",
            Wrap
        ]).filter(([StageId]) => StageId)
    );
    const RetainedStageIds = new Set();

    Stages.forEach((Stage, Index) => {
        const StageId = String(Stage.id);
        let Wrap = ExistingNodes.get(StageId);
        if (!Wrap) {
            const Template = document.createElement("template");
            Template.innerHTML = BuildStageNode(Stage, Index + 1).trim();
            Wrap = Template.content.firstElementChild;
        }
        UpdateStageNodeElement(Wrap, Stage, Index + 1);
        RetainedStageIds.add(StageId);

        const TargetPosition = Route.children[Index + 3] || null;
        if (TargetPosition !== Wrap) Route.insertBefore(Wrap, TargetPosition);
    });

    for (const [StageId, Wrap] of ExistingNodes) {
        if (!RetainedStageIds.has(StageId)) Wrap.remove();
    }

    UpdateStageBriefingElement(Briefing, SelectedStage);
    ApplyChapterMapGradients(Mount);
}

function SetChapterMapText(Element, Value) {
    const Text = String(Value ?? "");
    if (Element && Element.textContent !== Text) Element.textContent = Text;
}

function UpdateStageNodeElement(Wrap, Stage, Position) {
    const Unlocked = IsStageUnlocked(LevelPageState.Save, Stage.id);
    const Stars = GetStageStars(LevelPageState.Save, Stage.id);
    const Completed = Stars > 0;
    const FocusStageId = GetChapterFocusStageId(LevelPageState.SelectedWorldId);
    const Current = !Completed && FocusStageId === Stage.id;
    const Selected = LevelPageState.SelectedStageId === Stage.id;
    const Classes = [
        "StageNode", Unlocked ? "" : "Locked", Completed ? "Completed" : "",
        Current ? "Current" : "", Selected ? "Selected" : ""
    ].filter(Boolean).join(" ");
    const Button = Wrap.querySelector(".StageNode[data-stage-node]");
    const Difficulty = Wrap.querySelector(".StageNodeDifficulty");
    const Label = Wrap.querySelector(".StageNodeLabel");
    if (!Button) return;

    Wrap.dataset.position = String(Position);
    const WrapClass = "StageNodeWrap" + (Selected ? " Selected" : "") + (Current ? " CurrentTarget" : "");
    if (Wrap.className !== WrapClass) Wrap.className = WrapClass;
    SetChapterMapText(Difficulty, String(Stage.difficulty || "Normal").toUpperCase());
    SetChapterMapText(Label, Stage.name);

    if (Button.className !== Classes) Button.className = Classes;
    Button.disabled = !Unlocked;
    Button.dataset.stageNode = String(Stage.id);
    const SurfaceName = Unlocked
        ? (Completed ? "chapter-map-stage-node-completed" : "chapter-map-stage-node")
        : "";
    if (SurfaceName) {
        if (Button.dataset.storyGradientSurface !== SurfaceName) {
            Button.dataset.storyGradientSurface = SurfaceName;
        }
    } else {
        Button.removeAttribute("data-story-gradient-surface");
    }
    Button.setAttribute("aria-label", Unlocked
        ? "Level " + Stage.levelNumber + ": " + Stage.name
        : "Level " + Stage.levelNumber + ": Locked until earlier progress is completed");

    const HasLock = Boolean(Button.querySelector(".StageNodeLock"));
    if (Unlocked && (HasLock || Button.textContent.trim() !== String(Stage.levelNumber))) {
        SetChapterMapText(Button, Stage.levelNumber);
    } else if (!Unlocked && !HasLock) {
        Button.innerHTML = `
            <span class="StageNodeLock" aria-hidden="true">
                <svg viewBox="0 0 24 24" focusable="false">
                    <rect x="5.5" y="10" width="13" height="10" rx="2"></rect>
                    <path d="M8 10V7.8a4 4 0 0 1 8 0V10"></path>
                </svg>
            </span>
        `;
    }
}

function UpdateStageBriefingElement(Briefing, Stage) {
    const Unlocked = IsStageUnlocked(LevelPageState.Save, Stage.id);
    const Stars = GetStageStars(LevelPageState.Save, Stage.id);
    const Status = !Unlocked ? "Locked"
        : Stars > 0 ? "Cleared"
        : LevelPageState.Save.currentStage === Stage.id ? "Current" : "Open";

    SetChapterMapText(Briefing.querySelector("[data-briefing-level]"), "Level " + Stage.levelNumber);
    SetChapterMapText(Briefing.querySelector("[data-briefing-title]"), Stage.name);
    SetChapterMapText(Briefing.querySelector("[data-briefing-difficulty]"), Stage.difficulty);
    SetChapterMapText(Briefing.querySelector("[data-briefing-status]"), Status);
    SetChapterMapText(Briefing.querySelector("[data-briefing-par]"), "3★ Per " + Stage.par);
    SetChapterMapText(Briefing.querySelector("[data-briefing-objective]"), Stage.objective);
    SetChapterMapText(Briefing.querySelector("[data-briefing-threat]"), Stage.threat);
    SetChapterMapText(Briefing.querySelector("[data-briefing-survival]"), Stage.survivalRule);

    const StarElements = Briefing.querySelectorAll("[data-briefing-stars] span");
    StarElements.forEach((Star, Index) => Star.classList.toggle("Filled", Index < Stars));

    const PlayButton = Briefing.querySelector(".BriefingPlay");
    if (PlayButton) {
        PlayButton.disabled = !Unlocked;
        if (Unlocked) PlayButton.dataset.stageId = String(Stage.id);
        else PlayButton.removeAttribute("data-stage-id");
        SetChapterMapText(PlayButton, Unlocked ? "Open This Page" : "Level Locked");
    }
}

function BuildStageNode(Stage, Position) {
    const Unlocked = IsStageUnlocked(LevelPageState.Save, Stage.id);
    const Stars = GetStageStars(LevelPageState.Save, Stage.id);
    const Completed = Stars > 0;
    const FocusStageId = GetChapterFocusStageId(LevelPageState.SelectedWorldId);
    const Current = !Completed && FocusStageId === Stage.id;
    const Selected = LevelPageState.SelectedStageId === Stage.id;
    const Classes = ["StageNode", Unlocked ? "" : "Locked", Completed ? "Completed" : "", Current ? "Current" : "", Selected ? "Selected" : ""].filter(Boolean).join(" ");

    return `
        <div class="StageNodeWrap ${Selected ? "Selected" : ""} ${Current ? "CurrentTarget" : ""}" data-position="${Position}">
            <div class="StageNodeDifficulty">${EscapeText(String(Stage.difficulty || "Normal").toUpperCase())}</div>
            <button class="${Classes}" type="button" data-stage-node="${EscapeText(Stage.id)}" data-story-gradient-surface="${Unlocked ? (Completed ? "chapter-map-stage-node-completed" : "chapter-map-stage-node") : ""}" ${Unlocked ? "" : "disabled"} aria-label="${Unlocked ? `Level ${Stage.levelNumber}: ${EscapeText(Stage.name)}` : `Level ${Stage.levelNumber}: Locked until earlier progress is completed`}">
                ${Unlocked ? EscapeText(Stage.levelNumber) : `
                    <span class="StageNodeLock" aria-hidden="true">
                        <svg viewBox="0 0 24 24" focusable="false">
                            <rect x="5.5" y="10" width="13" height="10" rx="2"></rect>
                            <path d="M8 10V7.8a4 4 0 0 1 8 0V10"></path>
                        </svg>
                    </span>
                `}
            </button>
            <div class="StageNodeLabel">${EscapeText(Stage.name)}</div>
        </div>
    `;
}

function BuildStageBriefing(Stage) {
    const Unlocked = IsStageUnlocked(LevelPageState.Save, Stage.id);
    const Stars = GetStageStars(LevelPageState.Save, Stage.id);
    const Status = !Unlocked ? "Locked" : Stars > 0 ? "Cleared" : LevelPageState.Save.currentStage === Stage.id ? "Current" : "Open";

    return `
        <div class="BriefingTop">
            <div class="BriefingLevel">Level ${Stage.levelNumber}</div>
            <h3 class="BriefingTitle">${EscapeText(Stage.name)}</h3>
            <div class="BriefingBadges">
                <span class="BriefingBadge Gold">${EscapeText(Stage.difficulty)}</span>
                <span class="BriefingBadge">${Status}</span>
                <span class="BriefingBadge">3★ Per ${Stage.par}</span>
            </div>
        </div>
        <div class="BriefingSection"><span class="BriefingLabel">Objective</span><p>${EscapeText(Stage.objective)}</p></div>
        <div class="BriefingSection"><span class="BriefingLabel">Threat</span><p>${EscapeText(Stage.threat)}</p></div>
        <div class="BriefingSection"><span class="BriefingLabel">Must Survive</span><p>${EscapeText(Stage.survivalRule)}</p></div>
        <div class="BriefingStars">${BuildStars(Stars)}</div>
        <button class="BriefingPlay" type="button" data-story-gradient-surface="chapter-map-briefing-play" ${Unlocked ? `data-stage-id="${EscapeText(Stage.id)}"` : "disabled"}>${Unlocked ? "Open This Page" : "Level Locked"}</button>
    `;
}

function BuildStars(Count) {
    const Stars = Number(Count || 0);
    let Html = "";
    for (let Index = 0; Index < 3; Index += 1) Html += `<span class="${Index < Stars ? "Filled" : ""}">★</span>`;
    return Html;
}
