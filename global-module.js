(() => {
    "use strict";

    const Root = document.documentElement;
    const Registry = new Map();
    const SurfaceRegistry = new Map();
    const SurfaceStates = new WeakMap();
    const BackdropLayerCache = new WeakMap();
    const GradientInlineStyleSignatures = new WeakMap();
    let GradientTagPasses = 0;
    let DeferredBackdropTheme = "";

    function IsCssGradientImage(Value) {
        return /(?:repeating-)?(?:linear|radial|conic)-gradient\s*\(/i.test(String(Value || ""));
    }

    function FormatCssPercent(Value) {
        const NumberValue = Math.max(0, Math.min(1, Number(Value) || 0));
        return Number((NumberValue * 100).toFixed(4)) + "%";
    }

    function SerializeGradientStops(Stops, RadiusScale = 1) {
        return Stops.map(Stop => {
            const Position = Math.max(0, Math.min(1, Number(Stop.at) || 0)) * RadiusScale;
            return String(Stop.color || "transparent") + " " + FormatCssPercent(Position);
        }).join(", ");
    }

    function SerializeSurfaceLayer(Layer) {
        const Stops = SerializeGradientStops(Layer.stops || [], Layer.type === "radial"
            ? Math.max(0.01, Math.min(2, Number(Layer.radiusScale ?? 1)))
            : 1);
        if (Layer.type === "radial") {
            const X = Math.max(0, Math.min(1, Number(Layer.x ?? 0.5)));
            const Y = Math.max(0, Math.min(1, Number(Layer.y ?? 0.5)));
            return "radial-gradient(circle farthest-corner at "
                + FormatCssPercent(X) + " " + FormatCssPercent(Y) + " in srgb, " + Stops + ")";
        }
        const Angle = Number.isFinite(Number(Layer.angle)) ? Number(Layer.angle) : 180;
        return "linear-gradient(" + Angle + "deg in srgb, " + Stops + ")";
    }

    function BuildSurfaceImage(Definition) {
        const Layers = [];
        if (Definition.top && Definition.bottom) {
            Layers.push(SerializeSurfaceLayer({
                type: "linear",
                angle: 180,
                stops: [
                    { at: 0, color: Definition.top },
                    { at: 1, color: Definition.bottom }
                ]
            }));
            if (Definition.overlayTop && Definition.overlayBottom) {
                Layers.push(SerializeSurfaceLayer({
                    type: "linear",
                    angle: 180,
                    stops: [
                        { at: 0, color: Definition.overlayTop },
                        { at: 1, color: Definition.overlayBottom }
                    ]
                }));
            }
            if (Definition.highlight !== "rgba(0,0,0,0)") {
                Layers.push(SerializeSurfaceLayer({
                    type: "radial",
                    x: Definition.highlightX,
                    y: Definition.highlightY,
                    radiusScale: Definition.highlightRadius,
                    stops: [
                        { at: 0, color: Definition.highlight },
                        { at: 1, color: "rgba(0,0,0,0)"
                        }
                    ]
                }));
            }
        } else {
            for (const Layer of Definition.layers) Layers.push(SerializeSurfaceLayer(Layer));
        }
        return Layers.reverse().join(", ");
    }

    function RegisterSurface(Name, Definition) {
        const Key = String(Name || "").trim().toLowerCase();
        if (!/^[a-z][a-z0-9-]{0,47}$/.test(Key) || !Definition || typeof Definition !== "object") return false;
        const HasLegacyBase = Boolean(Definition.top && Definition.bottom);
        const HasLayers = Array.isArray(Definition.layers) && Definition.layers.length > 0;
        if (!HasLegacyBase && !HasLayers) return false;

        const Layers = HasLayers ? Definition.layers.map(Layer => Object.freeze({
            type: Layer.type === "radial" ? "radial" : "linear",
            angle: Number.isFinite(Number(Layer.angle)) ? Number(Layer.angle) : 180,
            x: Math.max(0, Math.min(1, Number(Layer.x ?? 0.5))),
            y: Math.max(0, Math.min(1, Number(Layer.y ?? 0.5))),
            radiusScale: Math.max(0.01, Math.min(2, Number(Layer.radiusScale ?? 1))),
            stops: (Array.isArray(Layer.stops) ? Layer.stops : []).map(Stop => Object.freeze({
                at: Math.max(0, Math.min(1, Number(Stop.at))),
                color: String(Stop.color || "transparent")
            }))
        })) : [];

        const Surface = {
            top: String(Definition.top || ""),
            bottom: String(Definition.bottom || ""),
            overlayTop: String(Definition.overlayTop || ""),
            overlayBottom: String(Definition.overlayBottom || ""),
            highlight: String(Definition.highlight || "rgba(0,0,0,0)"),
            highlightX: Math.max(0, Math.min(1, Number(Definition.highlightX ?? 0.5))),
            highlightY: Math.max(0, Math.min(1, Number(Definition.highlightY ?? 0.5))),
            highlightRadius: Math.max(0.01, Math.min(1, Number(Definition.highlightRadius ?? 0.24))),
            backgroundColor: String(Definition.backgroundColor || Definition.bottom || ""),
            alpha: Definition.alpha === true,
            layers: Layers
        };
        Surface.image = BuildSurfaceImage(Surface);
        SurfaceRegistry.set(Key, Object.freeze(Surface));
        return true;
    }

    function GetClassSuffix(Element, Prefix, Fallback) {
        for (const ClassName of Element.classList) {
            if (ClassName.startsWith(Prefix)) return ClassName.slice(Prefix.length).toLowerCase();
        }
        return Fallback;
    }

    function GetAutomaticSurfaceName(Element) {
        if (Element.classList.contains("StorySocialChat") || Element.classList.contains("StorySocialChatView")) {
            return "social-chat";
        }
        if (Element.classList.contains("ChapterGameHeader")) {
            return "chapter-header-" + GetClassSuffix(Element, "Theme-", "default");
        }
        if (Element.classList.contains("StageMapArea")) {
            return "stage-map-" + GetClassSuffix(Element, "Theme-", "default");
        }
        if (Element.classList.contains("GameScene")) {
            return "scene-background-" + GetClassSuffix(Element, "SceneTheme-", "fromville");
        }
        const Scene = Element.closest(".GameScene");
        if (Scene && Element.classList.contains("SceneAtmosphere")) {
            const Theme = GetClassSuffix(Scene, "SceneTheme-", "fromville");
            if (Theme === "fromville") return "scene-atmosphere-fromville";
        }
        return "";
    }

    function RestoreSurfaceState(Element, State) {
        if (!State) return;
        for (const [Property, Applied] of Object.entries(State.applied)) {
            const Current = {
                value: Element.style.getPropertyValue(Property),
                priority: Element.style.getPropertyPriority(Property)
            };
            if (Current.value !== Applied.value || Current.priority !== Applied.priority) {
                // Another script changed this inline declaration after the
                // gradient engine applied it. Preserve that newer value as the
                // next restore target instead of overwriting it.
                State.original[Property] = Current;
                continue;
            }
            const Original = State.original[Property] || { value: "", priority: "" };
            if (Original.value) Element.style.setProperty(Property, Original.value, Original.priority);
            else Element.style.removeProperty(Property);
        }
        State.applied = {};
        State.appliedName = "";
        State.signature = "";
        delete Element.dataset.storyGradientSurfaceReady;
    }

    function ApplySurfaceProperty(Element, State, Property, Value) {
        if (!Object.prototype.hasOwnProperty.call(State.original, Property)) {
            State.original[Property] = {
                value: Element.style.getPropertyValue(Property),
                priority: Element.style.getPropertyPriority(Property)
            };
        }
        const CurrentValue = Element.style.getPropertyValue(Property);
        const CurrentPriority = Element.style.getPropertyPriority(Property);
        if (CurrentValue !== Value || CurrentPriority) Element.style.setProperty(Property, Value);
        // CSSOM serializes CSS gradients (spacing, colour channels, and
        // interpolation syntax). Store the serialized declaration so restore
        // compares like with like in the browser.
        State.applied[Property] = {
            value: Element.style.getPropertyValue(Property),
            priority: Element.style.getPropertyPriority(Property)
        };
    }

    function ApplyRegisteredSurface(Element) {
        if (!Element || Element.nodeType !== 1) return false;
        let State = SurfaceStates.get(Element);

        if (document.body?.classList.contains("GamePage")) {
            if (State) RestoreSurfaceState(Element, State);
            return false;
        }

        const AutomaticName = GetAutomaticSurfaceName(Element);
        let Name = String(Element.dataset.storyGradientSurface || "").trim().toLowerCase();
        if (Element.dataset.storyGradientSurfaceAuto === "true") {
            if (AutomaticName && Name !== AutomaticName) {
                Element.dataset.storyGradientSurface = AutomaticName;
                Name = AutomaticName;
            } else if (!AutomaticName) {
                Element.removeAttribute("data-story-gradient-surface");
                delete Element.dataset.storyGradientSurfaceAuto;
                Name = "";
            }
        } else if (!Name && AutomaticName) {
            Element.dataset.storyGradientSurface = AutomaticName;
            Element.dataset.storyGradientSurfaceAuto = "true";
            Name = AutomaticName;
        }

        const Definition = SurfaceRegistry.get(Name);
        if (!Name || !Definition || !Definition.image) {
            if (State) RestoreSurfaceState(Element, State);
            return false;
        }

        const IsSceneBackground = Name.startsWith("scene-background-");
        const Signature = Name + "\u001f" + Definition.image + "\u001f" + Definition.backgroundColor;
        if (State?.signature === Signature && State.appliedName === Name) return true;

        if (State) RestoreSurfaceState(Element, State);
        else {
            State = { original: {}, applied: {}, appliedName: "", signature: "" };
            SurfaceStates.set(Element, State);
        }

        if (IsSceneBackground) {
            ApplySurfaceProperty(Element, State, "--SceneBackground", Definition.image);
        } else {
            ApplySurfaceProperty(Element, State, "background-color", Definition.backgroundColor || "transparent");
            ApplySurfaceProperty(Element, State, "background-image", Definition.image);
        }

        State.appliedName = Name;
        State.signature = Signature;
        Element.dataset.storyGradientSurfaceReady = "true";
        return true;
    }

    function ApplySurfaceTree(Element = document.body) {
        if (!Element || Element.nodeType !== 1) return 0;
        if (document.body?.classList.contains("GamePage")) return 0;
        let Count = ApplyRegisteredSurface(Element) ? 1 : 0;
        for (const Child of Element.querySelectorAll("*")) {
            if (ApplyRegisteredSurface(Child)) Count += 1;
        }
        return Count;
    }

    RegisterSurface("social-chat", {
        top: "#352a23",
        bottom: "#28201b",
        highlight: "rgba(216,177,117,.13)",
        highlightX: 0.88,
        highlightY: 0.08,
        highlightRadius: 0.24
    });

    RegisterSurface("social-chat-empty", {
        top: "#352a23",
        bottom: "#28201b",
        overlayTop: "rgba(53,42,35,.4)",
        overlayBottom: "rgba(40,32,27,.76)",
        highlight: "rgba(240,204,144,.08)",
        highlightX: 0.5,
        highlightY: 0.35,
        highlightRadius: 0.31
    });

    RegisterSurface("chapter-header-default", {
        layers: [{ type: "linear", angle: 110, stops: [
            { at: 0, color: "#3b2317" },
            { at: 0.64, color: "#1d110c" },
            { at: 1, color: "#422619" }
        ] }]
    });
    RegisterSurface("chapter-header-fromville", {
        layers: [{ type: "linear", angle: 110, stops: [
            { at: 0, color: "#35251d" },
            { at: 0.62, color: "#101513" },
            { at: 1, color: "#27352f" }
        ] }]
    });
    RegisterSurface("chapter-header-anime", {
        layers: [{ type: "linear", angle: 110, stops: [
            { at: 0, color: "#3f1729" },
            { at: 0.60, color: "#16101f" },
            { at: 1, color: "#55243f" }
        ] }]
    });
    RegisterSurface("chapter-header-manor", {
        layers: [{ type: "linear", angle: 110, stops: [
            { at: 0, color: "#25283a" },
            { at: 0.62, color: "#12131c" },
            { at: 1, color: "#3f3441" }
        ] }]
    });
    RegisterSurface("chapter-header-forest", {
        layers: [{ type: "linear", angle: 110, stops: [
            { at: 0, color: "#24331f" },
            { at: 0.62, color: "#0f170f" },
            { at: 1, color: "#40522c" }
        ] }]
    });
    RegisterSurface("chapter-header-city", {
        layers: [{ type: "linear", angle: 110, stops: [
            { at: 0, color: "#203445" },
            { at: 0.62, color: "#10171e" },
            { at: 1, color: "#334c60" }
        ] }]
    });

    RegisterSurface("stage-map-default", {
        backgroundColor: "#160d09",
        layers: [
            { type: "linear", angle: 145, stops: [
                { at: 0, color: "#2b1a12" },
                { at: 0.62, color: "#160d09" },
                { at: 1, color: "#21140e" }
            ] },
            { type: "radial", x: 0.18, y: 0.20, radiusScale: 0.22, stops: [
                { at: 0, color: "rgba(222,174,100,.08)" },
                { at: 0.22, color: "rgba(0,0,0,0)" },
                { at: 1, color: "rgba(0,0,0,0)" }
            ] }
        ]
    });
    RegisterSurface("stage-map-fromville", {
        backgroundColor: "#111713",
        layers: [
            { type: "linear", angle: 145, stops: [
                { at: 0, color: "#223028" }, { at: 0.64, color: "#111713" }, { at: 1, color: "#0a0e0c" }
            ] },
            { type: "radial", x: 0.78, y: 0.20, radiusScale: 0.18, stops: [
                { at: 0, color: "rgba(207,222,197,.12)" }, { at: 0.18, color: "rgba(0,0,0,0)" }, { at: 1, color: "rgba(0,0,0,0)" }
            ] }
        ]
    });
    RegisterSurface("stage-map-anime", {
        backgroundColor: "#120c19",
        layers: [
            { type: "linear", angle: 145, stops: [
                { at: 0, color: "#2b1020" }, { at: 0.63, color: "#120c19" }, { at: 1, color: "#1d0d1a" }
            ] },
            { type: "radial", x: 0.78, y: 0.18, radiusScale: 0.20, stops: [
                { at: 0, color: "rgba(255,93,178,.15)" }, { at: 0.20, color: "rgba(0,0,0,0)" }, { at: 1, color: "rgba(0,0,0,0)" }
            ] }
        ]
    });
    RegisterSurface("stage-map-manor", {
        backgroundColor: "#101219",
        layers: [
            { type: "linear", angle: 145, stops: [
                { at: 0, color: "#222535" }, { at: 0.65, color: "#101219" }, { at: 1, color: "#1a1720" }
            ] },
            { type: "radial", x: 0.76, y: 0.20, radiusScale: 0.18, stops: [
                { at: 0, color: "rgba(174,183,219,.13)" }, { at: 0.18, color: "rgba(0,0,0,0)" }, { at: 1, color: "rgba(0,0,0,0)" }
            ] }
        ]
    });
    RegisterSurface("stage-map-forest", {
        backgroundColor: "#0d150e",
        layers: [
            { type: "linear", angle: 145, stops: [
                { at: 0, color: "#202e1c" }, { at: 0.65, color: "#0d150e" }, { at: 1, color: "#151e12" }
            ] },
            { type: "radial", x: 0.76, y: 0.18, radiusScale: 0.18, stops: [
                { at: 0, color: "rgba(171,203,126,.12)" }, { at: 0.18, color: "rgba(0,0,0,0)" }, { at: 1, color: "rgba(0,0,0,0)" }
            ] }
        ]
    });
    RegisterSurface("stage-map-city", {
        backgroundColor: "#0d141a",
        layers: [
            { type: "linear", angle: 145, stops: [
                { at: 0, color: "#1b2c38" }, { at: 0.65, color: "#0d141a" }, { at: 1, color: "#15222c" }
            ] },
            { type: "radial", x: 0.78, y: 0.16, radiusScale: 0.18, stops: [
                { at: 0, color: "rgba(94,167,221,.13)" }, { at: 0.18, color: "rgba(0,0,0,0)" }, { at: 1, color: "rgba(0,0,0,0)" }
            ] }
        ]
    });

    function BuildStripeStops(Color, Segments = 24, SolidRatio = 12 / 22) {
        const Stops = [];
        for (let Index = 0; Index < Segments; Index += 1) {
            const Start = Index / Segments;
            const End = Math.min(1, Start + SolidRatio / Segments);
            Stops.push({ at: Start, color: Color });
            Stops.push({ at: End, color: "rgba(0,0,0,0)" });
        }
        if (Stops[Stops.length - 1]?.at < 1) {
            Stops.push({ at: 1, color: "rgba(0,0,0,0)" });
        }
        return Stops;
    }

    RegisterSurface("chapter-map-header", {
        backgroundColor: "#1d110c",
        layers: [{ type: "linear", angle: 180, stops: [
            { at: 0, color: "rgba(54,31,20,.97)" },
            { at: 1, color: "rgba(29,17,11,.98)" }
        ] }]
    });
    RegisterSurface("chapter-map-header-button", {
        backgroundColor: "#362014",
        layers: [{ type: "linear", angle: 180, stops: [
            { at: 0, color: "#5a3722" },
            { at: 1, color: "#362014" }
        ] }]
    });
    RegisterSurface("chapter-map-world-tab", {
        backgroundColor: "#24150e",
        layers: [{ type: "linear", angle: 180, stops: [
            { at: 0, color: "#3c2418" },
            { at: 1, color: "#24150e" }
        ] }]
    });
    RegisterSurface("chapter-map-world-tab-active", {
        backgroundColor: "#352015",
        layers: [{ type: "linear", angle: 180, stops: [
            { at: 0, color: "#684126" },
            { at: 1, color: "#352015" }
        ] }]
    });
    RegisterSurface("chapter-map-stage-node", {
        backgroundColor: "#301c12",
        layers: [{ type: "radial", x: 0.34, y: 0.27, radiusScale: 0.92, stops: [
            { at: 0, color: "#67432a" },
            { at: 1, color: "#301c12" }
        ] }]
    });
    RegisterSurface("chapter-map-stage-node-completed", {
        backgroundColor: "#a56b2a",
        layers: [{ type: "radial", x: 0.34, y: 0.27, radiusScale: 0.92, stops: [
            { at: 0, color: "#f0c575" },
            { at: 1, color: "#a56b2a" }
        ] }]
    });
    RegisterSurface("chapter-map-briefing", {
        backgroundColor: "#1d110c",
        layers: [{ type: "linear", angle: 180, stops: [
            { at: 0, color: "#2f1c13" },
            { at: 1, color: "#1d110c" }
        ] }]
    });
    RegisterSurface("chapter-map-briefing-play", {
        backgroundColor: "#ba7730",
        layers: [{ type: "linear", angle: 180, stops: [
            { at: 0, color: "#f0c574" },
            { at: 1, color: "#ba7730" }
        ] }]
    });
    RegisterSurface("chapter-map-route-horizontal", {
        backgroundColor: "transparent",
        alpha: true,
        layers: [{ type: "linear", angle: 90, stops: BuildStripeStops("rgba(213,166,96,.55)") }]
    });
    RegisterSurface("chapter-map-route-vertical", {
        backgroundColor: "transparent",
        alpha: true,
        layers: [{ type: "linear", angle: 180, stops: BuildStripeStops("rgba(213,166,96,.55)") }]
    });

    RegisterSurface("scene-background-fromville", {
        backgroundColor: "#080b0a",
        layers: [
            { type: "linear", angle: 180, stops: [
                { at: 0, color: "#202d29" }, { at: 0.46, color: "#121a17" }, { at: 1, color: "#080b0a" }
            ] },
            { type: "radial", x: 0.78, y: 0.17, radiusScale: 0.12, stops: [
                { at: 0, color: "rgba(220,228,204,.6)" },
                { at: 0.03, color: "rgba(220,228,204,.12)" },
                { at: 0.035, color: "rgba(0,0,0,0)" },
                { at: 0.12, color: "rgba(0,0,0,0)" },
                { at: 1, color: "rgba(0,0,0,0)" }
            ] }
        ]
    });
    RegisterSurface("scene-background-anime", {
        backgroundColor: "#130d1a",
        layers: [
            { type: "linear", angle: 135, stops: [
                { at: 0, color: "#2c1028" }, { at: 0.48, color: "#130d1a" }, { at: 1, color: "#35142e" }
            ] },
            { type: "radial", x: 0.76, y: 0.20, radiusScale: 0.20, stops: [
                { at: 0, color: "rgba(255,68,166,.28)" }, { at: 0.20, color: "rgba(0,0,0,0)" }, { at: 1, color: "rgba(0,0,0,0)" }
            ] }
        ]
    });
    RegisterSurface("scene-background-manor", {
        backgroundColor: "#11131b",
        layers: [
            { type: "linear", angle: 145, stops: [
                { at: 0, color: "#252839" }, { at: 0.52, color: "#11131b" }, { at: 1, color: "#211b26" }
            ] },
            { type: "radial", x: 0.72, y: 0.17, radiusScale: 0.17, stops: [
                { at: 0, color: "rgba(196,203,235,.22)" }, { at: 0.17, color: "rgba(0,0,0,0)" }, { at: 1, color: "rgba(0,0,0,0)" }
            ] }
        ]
    });
    RegisterSurface("scene-background-forest", {
        backgroundColor: "#0d160e",
        layers: [
            { type: "linear", angle: 145, stops: [
                { at: 0, color: "#21351e" }, { at: 0.54, color: "#0d160e" }, { at: 1, color: "#182315" }
            ] },
            { type: "radial", x: 0.76, y: 0.20, radiusScale: 0.16, stops: [
                { at: 0, color: "rgba(181,212,130,.18)" }, { at: 0.16, color: "rgba(0,0,0,0)" }, { at: 1, color: "rgba(0,0,0,0)" }
            ] }
        ]
    });
    RegisterSurface("scene-background-city", {
        backgroundColor: "#0c151c",
        layers: [
            { type: "linear", angle: 145, stops: [
                { at: 0, color: "#1c3444" }, { at: 0.52, color: "#0c151c" }, { at: 1, color: "#152a37" }
            ] },
            { type: "radial", x: 0.72, y: 0.15, radiusScale: 0.19, stops: [
                { at: 0, color: "rgba(83,170,230,.18)" }, { at: 0.19, color: "rgba(0,0,0,0)" }, { at: 1, color: "rgba(0,0,0,0)" }
            ] }
        ]
    });

    RegisterSurface("scene-atmosphere-fromville", {
        alpha: true,
        layers: [
            { type: "linear", angle: 180, stops: [
                { at: 0, color: "rgba(0,0,0,0)" },
                { at: 0.54, color: "rgba(0,0,0,0)" },
                { at: 0.54, color: "rgba(126,145,133,.11)" },
                { at: 0.66, color: "rgba(126,145,133,.11)" },
                { at: 0.66, color: "rgba(0,0,0,0)" },
                { at: 1, color: "rgba(0,0,0,0)" }
            ] },
            { type: "linear", angle: 90, stops: [
                { at: 0, color: "rgba(0,0,0,0)" },
                { at: 0.09, color: "rgba(0,0,0,0)" },
                { at: 0.09, color: "rgba(0,0,0,.55)" },
                { at: 0.11, color: "rgba(0,0,0,.55)" },
                { at: 0.11, color: "rgba(0,0,0,0)" },
                { at: 0.23, color: "rgba(0,0,0,0)" },
                { at: 0.23, color: "rgba(0,0,0,.5)" },
                { at: 0.25, color: "rgba(0,0,0,.5)" },
                { at: 0.25, color: "rgba(0,0,0,0)" },
                { at: 0.76, color: "rgba(0,0,0,0)" },
                { at: 0.76, color: "rgba(0,0,0,.45)" },
                { at: 0.78, color: "rgba(0,0,0,.45)" },
                { at: 0.78, color: "rgba(0,0,0,0)" },
                { at: 1, color: "rgba(0,0,0,0)" }
            ] }
        ]
    });

    
    RegisterSurface("scene-failure-overlay", {
        alpha: true,
        layers: [
            { type: "linear", angle: 180, stops: [
                { at: 0, color: "rgba(141,19,16,.2)" },
                { at: 1, color: "rgba(0,0,0,.72)" }
            ] },
            { type: "radial", x: 0.5, y: 0.5, radiusScale: 1, stops: [
                { at: 0, color: "rgba(0,0,0,0)" },
                { at: 0.16, color: "rgba(0,0,0,0)" },
                { at: 0.70, color: "rgba(92,5,4,.42)" },
                { at: 1, color: "rgba(40,0,0,.78)" }
            ] }
        ]
    });
    RegisterSurface("scene-vignette", {
        alpha: true,
        layers: [
            { type: "radial", x: 0.5, y: 0.5, radiusScale: 1, stops: [
                { at: 0, color: "rgba(0,0,0,0)" },
                { at: 0.35, color: "rgba(0,0,0,0)" },
                { at: 1, color: "rgba(0,0,0,.38)" }
            ] },
            { type: "linear", angle: 180, stops: [
                { at: 0, color: "rgba(0,0,0,.08)" },
                { at: 0.42, color: "rgba(0,0,0,.02)" },
                { at: 1, color: "rgba(0,0,0,.72)" }
            ] }
        ]
    });

    function RegisterTheme(Name, Definition) {
        const Key = String(Name || "").trim().toLowerCase();
        if (!/^[a-z][a-z0-9-]{0,31}$/.test(Key) || !Definition || typeof Definition !== "object") return false;
        const Image = String(Definition.image || "").trim();
        if (!Image || /url\s*\(/i.test(Image)) return false;
        Registry.set(Key, Object.freeze({
            image: Image,
            repeat: String(Definition.repeat || "no-repeat"),
            size: String(Definition.size || "cover"),
            position: String(Definition.position || "center center"),
            attachment: String(Definition.attachment || "scroll"),
            color: String(Definition.color || "#4d301f")
        }));
        return true;
    }

    // Every page and registered surface stays on native CSS gradients. The
    // browser owns interpolation, sizing, hover states, and compositing.
    RegisterTheme("parchment", {
        image: "var(--story-theme-image-parchment)",
        repeat: "repeat, repeat, no-repeat, no-repeat, no-repeat",
        size: "120px 96px, 120px 96px, 100% 100%, 100% 100%, 100% 100%",
        position: "0 0, 0 0, center center, center center, center center"
    });
    RegisterTheme("home", {
        image: "var(--story-theme-image-parchment)",
        repeat: "repeat, repeat, no-repeat, no-repeat, no-repeat",
        size: "120px 96px, 120px 96px, 100vw 100vh, 100vw 100vh, 100vw 100vh",
        position: "0 0, 0 0, center center, center center, center center",
        attachment: "fixed, fixed, fixed, fixed, fixed"
    });
    RegisterTheme("terms", {
        image: "var(--story-theme-image-parchment)",
        repeat: "repeat, repeat, no-repeat, no-repeat, no-repeat",
        size: "120px 96px, 120px 96px, 100vw 100vh, 100vw 100vh, 100vw 100vh",
        position: "0 0, 0 0, center top, center top, center top",
        attachment: "fixed, fixed, fixed, fixed, fixed"
    });
    RegisterTheme("paper", {
        image: "var(--story-theme-image-paper)"
    });
    RegisterTheme("social", {
        image: "var(--story-theme-image-social)"
    });
    RegisterTheme("account-settings", {
        image: "none",
        color: "#8d6849"
    });
    RegisterTheme("account", {
        image: "var(--story-theme-image-account)",
        size: "100vw 100vh, 100vw 100vh",
        position: "center center, center center",
        attachment: "fixed, fixed"
    });
    RegisterTheme("multiplayer", {
        image: "var(--story-theme-image-account)"
    });
    RegisterTheme("levels", {
        image: "var(--story-theme-image-levels)"
    });
    RegisterTheme("think", {
        image: "var(--story-theme-image-think)",
        color: "#17110d"
    });

    // Keep registered page canvases mounted as independent compositor surfaces.
    // Route changes activate a cached layer rather than replacing one large
    // viewport gradient image.
    function EnsureGradientBackdropLayers(Backdrop) {
        if (!Backdrop) return new Map();
        let Layers = BackdropLayerCache.get(Backdrop);
        if (!Layers) {
            Layers = new Map();
            BackdropLayerCache.set(Backdrop, Layers);
        }
        for (const [Name, Definition] of Registry) {
            let Layer = Layers.get(Name);
            const IsNewLayer = !Layer || Layer.parentElement !== Backdrop;
            if (IsNewLayer) {
                Layer = document.createElement("div");
                Layer.className = "StoryGlobalGradientLayer";
                Layer.dataset.storyGradientBackdropTheme = Name;
                Layer.setAttribute("aria-hidden", "true");
                Backdrop.appendChild(Layer);
                Layers.set(Name, Layer);
            }
            const Style = Layer.style;
            const Values = [
                ["background-color", Definition.color],
                ["background-image", Definition.image],
                ["background-repeat", Definition.repeat],
                ["background-size", Definition.size],
                ["background-position", Definition.position],
                ["background-attachment", Definition.attachment]
            ];
            for (const [Property, Value] of Values) {
                if (Style.getPropertyValue(Property) !== Value) Style.setProperty(Property, Value);
            }

            // Preparing a destination theme must never fade the currently active
            // canvas. AttachHostedFrame() waits two animation frames after this
            // function returns so the destination can be prewarmed; only brand-new
            // layers receive the near-transparent initial opacity.
            if (IsNewLayer) Style.setProperty("opacity", "0.0001");
        }
        return Layers;
    }

    function ActivateGradientBackdrop(Name, Backdrop = document.getElementById("StoryGlobalGradientBackdrop")) {
        if (!Backdrop) return false;
        const Requested = String(Name || "").trim().toLowerCase();
        const Key = Registry.has(Requested) ? Requested : "parchment";
        const Layers = EnsureGradientBackdropLayers(Backdrop);
        if (!Layers.has(Key)) return false;
        for (const [LayerName, Layer] of Layers) {
            const Active = LayerName === Key;
            const Opacity = Active ? "1" : "0.0001";
            if (Layer.style.opacity !== Opacity) Layer.style.opacity = Opacity;
            if (Active) Layer.dataset.storyGradientBackdropActive = "true";
            else Layer.removeAttribute("data-story-gradient-backdrop-active");
        }
        Backdrop.dataset.storyGradient = "theme-" + Key;
        Backdrop.dataset.storyGradientActiveTheme = Key;
        return true;
    }

    function CommitBackdropTheme(Key, Options = {}) {
        if (Options.deferBackdrop === true) {
            DeferredBackdropTheme = Key;
            return true;
        }
        DeferredBackdropTheme = "";
        ActivateGradientBackdrop(Key);
        return true;
    }

    function DetectTheme() {
        const Body = document.body;
        if (!Body) return "parchment";
        const Explicit = String(Body.dataset.storyGradientTheme || "").trim().toLowerCase();
        if (Explicit) return Explicit;
        if (Body.classList.contains("StorySocialPage")) return "social";
        if (Body.classList.contains("ThinkPage")) return "think";
        if (Body.classList.contains("LevelSelectPage")) return "levels";
        if (Body.classList.contains("MultiplayerPage")) return "multiplayer";
        if (Body.classList.contains("AccountSettingsPage")) return "account-settings";
        if (Body.classList.contains("AccountPage")) return "account";
        if (Body.classList.contains("TermsPage")) return "terms";
        if (Body.classList.contains("paper-body")) return "paper";
        return "parchment";
    }

    function SetTheme(Name, Options = {}) {
        const Key = String(Name || "").trim().toLowerCase();
        const Definition = Registry.get(Key);
        if (!Definition) return false;

        const Properties = [
            ["--story-gradient-base", Definition.color],
            ["--story-global-gradient-image", Definition.image],
            ["--story-global-gradient-repeat", Definition.repeat],
            ["--story-global-gradient-size", Definition.size],
            ["--story-global-gradient-position", Definition.position],
            ["--story-global-gradient-attachment", Definition.attachment]
        ];
        // The home page preselects its GlobalModule theme in global-module.css
        // before first paint. Avoid writing the same multi-layer gradient tokens
        // inline after load, which can invalidate the root background while scrolling.
        if ((Key === "home" && document.body?.dataset.storyGradientTheme === "home")
            || (Key === "account" && document.body?.classList.contains("AccountPage"))) {
            // Home and auth declare their final canvas in CSS before first paint.
            // Do not rewrite the same theme variables inline after paint: that
            // causes a needless gradient style swap on browsers still laying out
            // the account form and measuring its content.
            for (const [Property] of Properties) {
                if (Root.style.getPropertyValue(Property)) Root.style.removeProperty(Property);
            }
            Root.dataset.storyGradient = Key;
            CommitBackdropTheme(Key, Options);
            return true;
        }

        // The shell paints registered layers directly. Avoid rewriting root
        // gradient tokens on each route and invalidating the full-page observer.
        if (document.getElementById("StoryShellRoot")) {
            Root.dataset.storyGradient = Key;
            CommitBackdropTheme(Key, Options);
            return true;
        }

        const ThemeIsUnchanged = Root.dataset.storyGradient === Key &&
            Properties.every(([Property, Value]) => Root.style.getPropertyValue(Property) === Value);
        if (ThemeIsUnchanged) {
            CommitBackdropTheme(Key, Options);
            return true;
        }

        Root.dataset.storyGradient = Key;
        for (const [Property, Value] of Properties) {
            if (Root.style.getPropertyValue(Property) !== Value) {
                Root.style.setProperty(Property, Value);
            }
        }
        CommitBackdropTheme(Key, Options);
        return true;
    }

    // A persistent shell owns one viewport backdrop for all of its route iframes.
    // The active child keeps native gradients on its content surfaces, but its
    // document canvas becomes transparent so switching frames never swaps or
    // reconstructs a second full-screen gradient.
    async function AttachHostedFrame(Frame, IsCurrent = () => true) {
        if (!Frame) return false;

        let ChildDocument;
        let ChildWindow;
        try {
            ChildDocument = Frame.contentDocument;
            ChildWindow = Frame.contentWindow;
        } catch {
            return false;
        }
        if (!ChildDocument?.documentElement || !ChildDocument.body) return false;

        let Theme = "";
        try {
            Theme = ChildWindow?.GlobalModule?.gradients?.detectTheme?.() || "";
        } catch {}
        if (!Registry.has(Theme)) Theme = "parchment";

        const HostBody = document.body;
        if (!HostBody) return false;
        if (HostBody.dataset.storyGradientTheme !== Theme) {
            HostBody.dataset.storyGradientTheme = Theme;
        }
        if (!SetTheme(Theme, { deferBackdrop: true })) return false;

        const Backdrop = document.getElementById("StoryGlobalGradientBackdrop");
        const Layers = EnsureGradientBackdropLayers(Backdrop);
        if (!Backdrop || !Layers.has(Theme)) return false;
        if (Backdrop.dataset.storyGradientActiveTheme !== Theme) {
            await new Promise(Resolve => requestAnimationFrame(() =>
                requestAnimationFrame(Resolve)
            ));
        }
        if (typeof IsCurrent === "function" && !IsCurrent()) {
            return { theme: Theme, hosted: false, cancelled: true };
        }
        if (!ActivateGradientBackdrop(Theme, Backdrop)) return false;
        if (DeferredBackdropTheme === Theme) DeferredBackdropTheme = "";

        ChildDocument.documentElement.dataset.storyShellHosted = "1";
        Frame.style.setProperty("background", "transparent", "important");
        Frame.style.setProperty("background-color", "transparent", "important");
        Frame.style.setProperty("background-image", "none", "important");

        return Object.freeze({ theme: Theme, hosted: true });
    }

    function ApplyTheme(Options = {}) {
        return SetTheme(DetectTheme(), Options);
    }

    function EnsureGlobalGradientBackdrop() {
        const Body = document.body;
        if (!Body) return null;

        let Backdrop = document.getElementById("StoryGlobalGradientBackdrop");
        if (!Backdrop) {
            Backdrop = document.createElement("div");
            Backdrop.id = "StoryGlobalGradientBackdrop";
        }

        // Keep one canonical, first-in-document backdrop on every route. Reusing
        // an existing node avoids a remove/reinsert paint gap during page activation.
        Backdrop.classList.add("StoryGlobalGradientBackdrop");
        Backdrop.dataset.storyGradient = "theme-" + DetectTheme();
        Backdrop.setAttribute("aria-hidden", "true");
        if (Backdrop.parentElement !== Body || Body.firstElementChild !== Backdrop) {
            Body.insertBefore(Backdrop, Body.firstChild);
        }
        EnsureGradientBackdropLayers(Backdrop);
        if (!DeferredBackdropTheme) ActivateGradientBackdrop(DetectTheme(), Backdrop);
        return Backdrop;
    }


    function SetGradientTag(Element, Attribute, Value) {
        const Current = Element.getAttribute(Attribute) || "";
        if (Value) {
            if (Current !== Value) Element.setAttribute(Attribute, Value);
        } else if (Current) {
            Element.removeAttribute(Attribute);
        }
    }

    // Layout-only inline style churn (width, position, transforms, etc.) cannot
    // change whether an element owns a native CSS gradient. Keep a compact signature
    // of background images and GlobalModule gradient tokens so the observer can skip
    // those unrelated updates without losing dynamic inline-gradient discovery.
    function GetGradientInlineStyleSignature(Element) {
        const Style = Element?.style;
        if (!Style) return "";
        const Properties = ["background", "background-image"].map(Property =>
            Property + ":" + Style.getPropertyValue(Property)
                + "!" + Style.getPropertyPriority(Property)
        );
        for (let Index = 0; Index < Style.length; Index += 1) {
            const Property = String(Style.item(Index) || "");
            const Normalized = Property.toLowerCase();
            if (Normalized.startsWith("--story-gradient-")
                || Normalized.startsWith("--story-theme-image-")) {
                Properties.push(Property + ":" + Style.getPropertyValue(Property)
                    + "!" + Style.getPropertyPriority(Property));
            }
        }
        return Properties.sort().join("\u001f");
    }

    // Discover native CSS gradients without changing how Chromium paints them.
    // The browser owns the actual gradient rendering; this registry only identifies
    // existing gradients and keeps newly inserted subtrees discoverable.
    function TagGradientElement(Element) {
        if (!Element || Element.nodeType !== 1) return false;
        GradientTagPasses += 1;
        GradientInlineStyleSignatures.set(Element, GetGradientInlineStyleSignature(Element));
        const Style = window.getComputedStyle(Element);
        const OwnTag = IsCssGradientImage(Style.backgroundImage) ? "native" : "";
        const BeforeStyle = window.getComputedStyle(Element, "::before");
        const BeforeTag = BeforeStyle.content !== "none" && BeforeStyle.display !== "none"
            && IsCssGradientImage(BeforeStyle.backgroundImage) ? "native" : "";
        const AfterStyle = window.getComputedStyle(Element, "::after");
        const AfterTag = AfterStyle.content !== "none" && AfterStyle.display !== "none"
            && IsCssGradientImage(AfterStyle.backgroundImage) ? "native" : "";
        const HasGradient = Boolean(OwnTag || BeforeTag || AfterTag);
        // A dedicated pseudo-element cache layer keeps the host's text/layout
        // out of its compositor texture. The marker is generic and page-independent.
        const HasDedicatedCompositorLayer = ["before", "after"]
            .includes(Element.dataset.storyGradientCompositorLayer || "");
        const IsCompositorHost = Boolean(OwnTag)
            && Element !== Root
            && Element !== document.body
            && Element.id !== "StoryGlobalGradientBackdrop"
            && !HasDedicatedCompositorLayer;

        // data-story-gradient is reserved for authored surface tokens such as
        // "token-001". Never overwrite application-owned semantic metadata.
        if (Element === Root) SetGradientTag(Element, "data-story-gradient-root", OwnTag);
        SetGradientTag(Element, "data-story-gradient-before", BeforeTag);
        SetGradientTag(Element, "data-story-gradient-after", AfterTag);
        SetGradientTag(Element, "data-story-gradient-managed",
            HasGradient ? "global-module" : "");
        SetGradientTag(Element, "data-story-gradient-compositor",
            IsCompositorHost ? "global-module" : "");
        return HasGradient;
    }

    function TagGradientTree(Element = document.body || Root) {
        if (!Element || Element.nodeType !== 1) return 0;
        let Count = TagGradientElement(Element) ? 1 : 0;
        for (const Child of Element.querySelectorAll("*")) {
            if (TagGradientElement(Child)) Count += 1;
        }
        return Count;
    }

    function RepairGradients() {
        ApplyTheme();
        EnsureGlobalGradientBackdrop();
        const RegisteredSurfaces = ApplySurfaceTree(document.body);
        const TaggedElements = TagGradientTree(document.body);
        return {
            theme: Root.dataset.storyGradient || "",
            registeredSurfaces: RegisteredSurfaces,
            taggedElements: TaggedElements,
            compositedElements: document.querySelectorAll('[data-story-gradient-compositor="global-module"], [data-story-gradient-before="native"], [data-story-gradient-after="native"]').length,
            rasterizedElements: 0
        };
    }

    window.GlobalModule = Object.freeze({
        version: "2.5.0",
        gradients: Object.freeze({
            registerTheme: RegisterTheme,
            setTheme: SetTheme,
            apply: ApplyTheme,
            repair: RepairGradients,
            detectTheme: DetectTheme,
            attachFrame: AttachHostedFrame,
            getTheme: () => Root.dataset.storyGradient || "",
            themes: () => Array.from(Registry.keys()),
            registerSurface: RegisterSurface,
            applySurfaces: ApplySurfaceTree,
            surfaceThemes: () => Array.from(SurfaceRegistry.keys()),
            tag: TagGradientTree,
            tagPasses: () => GradientTagPasses,
            taggedElements: () => document.querySelectorAll('[data-story-gradient-managed="global-module"]').length,
            discoveredElements: () => document.querySelectorAll('[data-story-gradient-managed="global-module"]').length,
            compositedElements: () => document.querySelectorAll('[data-story-gradient-compositor="global-module"], [data-story-gradient-before="native"], [data-story-gradient-after="native"]').length,
            rasterizedElements: () => 0
        })
    });

    // Root style changes frequently contain responsive layout values. Only
    // gradient/theme custom properties should trigger a page-wide discovery pass.
    function GetCssGradientRootStyleSignature() {
        return Array.from(Root.style)
            .filter(Property =>
                Property === "--story-gradient-base"
                || Property.startsWith("--story-global-gradient-")
                || Property.startsWith("--story-theme-image-")
                || Property.startsWith("--story-gradient-token-")
            )
            .sort()
            .map(Property => Property + ":" + Root.style.getPropertyValue(Property)
                + "!" + Root.style.getPropertyPriority(Property))
            .join("|");
    }

    let CssGradientRootStyleSignature = GetCssGradientRootStyleSignature();
    const IsGameplayPage = Boolean(document.body?.classList.contains("GamePage"));

    function HandleGradientMutations(Records) {
        let ThemeChanged = false;
        let StylesheetChanged = false;
        const AddedSubtrees = new Set();
        const ChangedElements = new Map();

        for (const Record of Records) {
            if (Record.type === "childList") {
                for (const Added of Record.addedNodes) {
                    if (Added.nodeType !== 1) continue;
                    AddedSubtrees.add(Added);
                    if (Added.matches("style, link[rel='stylesheet']")) {
                        StylesheetChanged = true;
                        if (Added.matches("link[rel='stylesheet']")) {
                            Added.addEventListener("load", () => TagGradientTree(document.body), { once: true });
                        }
                    }
                }
                continue;
            }

            if (Record.type !== "attributes") continue;
            if (Record.target === document.body
                && (Record.attributeName === "class" || Record.attributeName === "data-story-gradient-theme")) {
                ThemeChanged = true;
                continue;
            }
            if (Record.target === Root && Record.attributeName === "style") {
                const NextSignature = GetCssGradientRootStyleSignature();
                if (NextSignature !== CssGradientRootStyleSignature) {
                    CssGradientRootStyleSignature = NextSignature;
                    StylesheetChanged = true;
                }
                continue;
            }
            if (Record.target.matches?.("style, link[rel='stylesheet']")
                && (Record.attributeName === "href" || Record.attributeName === "rel")) {
                StylesheetChanged = true;
                continue;
            }
            if (Record.attributeName === "style") {
                const NextSignature = GetGradientInlineStyleSignature(Record.target);
                const PreviousSignature = GradientInlineStyleSignatures.get(Record.target) || "";
                if (NextSignature !== PreviousSignature) {
                    ChangedElements.set(Record.target, "style");
                }
                continue;
            }
            if (Record.attributeName === "class"
                || Record.attributeName === "data-story-gradient-surface"
                || Record.attributeName === "data-story-gradient-compositor-layer") {
                ChangedElements.set(Record.target, Record.attributeName);
            }
        }

        if (ThemeChanged) {
            const PreviousTheme = String(Root.dataset.storyGradient || "");
            const NextTheme = DetectTheme();
            ApplyTheme({ deferBackdrop: DeferredBackdropTheme === NextTheme });
            const CurrentTheme = String(Root.dataset.storyGradient || "");
            const Backdrop = document.getElementById("StoryGlobalGradientBackdrop");
            if (Backdrop) Backdrop.dataset.storyGradient = "theme-" + DetectTheme();
            if (PreviousTheme !== CurrentTheme) ApplySurfaceTree(document.body);
            CssGradientRootStyleSignature = GetCssGradientRootStyleSignature();
            StylesheetChanged = true;
        }

        if (StylesheetChanged) TagGradientTree(document.body);
        for (const Element of AddedSubtrees) {
            ApplySurfaceTree(Element);
            TagGradientTree(Element);
        }
        for (const [Element, AttributeName] of ChangedElements) {
            ApplyRegisteredSurface(Element);
            // Retag only the changed node. Descendants already have native CSS
            // declarations; scanning a whole page on each class/style mutation
            // was a known interaction-path regression.
            TagGradientElement(Element);
            if (AttributeName === "class" && Element.classList?.contains("GameScene")) {
                Element.querySelectorAll(".SceneAtmosphere").forEach(ApplyRegisteredSurface);
            }
        }
    }

    ApplyTheme();
    EnsureGlobalGradientBackdrop();
    ApplySurfaceTree(document.body);
    TagGradientTree(document.body);

    if (typeof MutationObserver === "function" && document.body) {
        const GradientObserver = new MutationObserver(HandleGradientMutations);
        const ObserverOptions = {
            childList: true,
            subtree: true
        };
        // Gameplay interactions are deliberately childList-only: class/style
        // churn from votes, timers, typing, and focus must not trigger computed
        // style scans during a frame.
        if (!IsGameplayPage) {
            ObserverOptions.attributes = true;
            ObserverOptions.attributeFilter = [
                "class", "style", "data-story-gradient-theme",
                "data-story-gradient-surface", "data-story-gradient-compositor-layer", "href", "rel"
            ];
        }
        GradientObserver.observe(Root, ObserverOptions);
    }

    Root.dataset.storyGradientTagger = "14";
})();
