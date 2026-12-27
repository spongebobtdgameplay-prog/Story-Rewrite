(() => {
    "use strict";
    const Root = document.documentElement;
    const Registry = new Map();
    const SurfaceRegistry = new Map();
    const SurfaceCache = new Map();
    const ObservedSurfaces = new WeakSet();
    let SurfaceResizeObserver = null;
    let SceneVignetteApplied = false;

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
            stops: (Array.isArray(Layer.stops) ? Layer.stops : []).map(Stop => ({
                at: Math.max(0, Math.min(1, Number(Stop.at))),
                color: String(Stop.color || "transparent")
            }))
        })) : [];
        SurfaceRegistry.set(Key, Object.freeze({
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
        }));
        return true;
    }

    function AddStops(Gradient, Stops) {
        for (const Stop of Stops) {
            Gradient.addColorStop(Stop.at, Stop.color);
        }
    }

    function DrawLinear(Context, Width, Height, Angle, Stops) {
        if (!Stops || Stops.length < 2) return;
        const Radians = Angle * Math.PI / 180;
        const DirectionX = Math.sin(Radians);
        const DirectionY = -Math.cos(Radians);
        const HalfLength = (Math.abs(Width * DirectionX) + Math.abs(Height * DirectionY)) / 2;
        const CenterX = Width / 2;
        const CenterY = Height / 2;
        const Gradient = Context.createLinearGradient(
            CenterX - DirectionX * HalfLength,
            CenterY - DirectionY * HalfLength,
            CenterX + DirectionX * HalfLength,
            CenterY + DirectionY * HalfLength
        );
        AddStops(Gradient, Stops);
        Context.fillStyle = Gradient;
        Context.fillRect(0, 0, Width, Height);
    }

    function DrawRadial(Context, Width, Height, Layer) {
        if (!Layer.stops || Layer.stops.length < 2) return;
        const X = Width * Layer.x;
        const Y = Height * Layer.y;
        const FarthestCorner = Math.max(
            Math.hypot(X, Y),
            Math.hypot(Width - X, Y),
            Math.hypot(X, Height - Y),
            Math.hypot(Width - X, Height - Y)
        );
        const Radius = Math.max(1, FarthestCorner * Layer.radiusScale);
        const Gradient = Context.createRadialGradient(X, Y, 0, X, Y, Radius);
        AddStops(Gradient, Layer.stops);
        Context.fillStyle = Gradient;
        Context.fillRect(0, 0, Width, Height);
    }

    function RenderSurface(Definition, Width, Height) {
        const Canvas = document.createElement("canvas");
        Canvas.width = Width;
        Canvas.height = Height;
        const Context = Canvas.getContext("2d", { alpha: Definition.alpha });
        if (!Context) return "";

        if (Definition.top && Definition.bottom) {
            DrawLinear(Context, Width, Height, 180, [
                { at: 0, color: Definition.top },
                { at: 1, color: Definition.bottom }
            ]);

            if (Definition.overlayTop && Definition.overlayBottom) {
                DrawLinear(Context, Width, Height, 180, [
                    { at: 0, color: Definition.overlayTop },
                    { at: 1, color: Definition.overlayBottom }
                ]);
            }

            if (Definition.highlight !== "rgba(0,0,0,0)") {
                DrawRadial(Context, Width, Height, {
                    x: Definition.highlightX,
                    y: Definition.highlightY,
                    radiusScale: Definition.highlightRadius,
                    stops: [
                        { at: 0, color: Definition.highlight },
                        { at: 1, color: "rgba(0,0,0,0)" }
                    ]
                });
            }
        } else {
            for (const Layer of Definition.layers) {
                if (Layer.type === "radial") {
                    DrawRadial(Context, Width, Height, Layer);
                } else {
                    DrawLinear(Context, Width, Height, Layer.angle, Layer.stops);
                }
            }
        }

        return Canvas.toDataURL("image/png");
    }

    function GetSurfaceImage(Name, Width, Height) {
        const Definition = SurfaceRegistry.get(Name);
        if (!Definition) return "";
        const CacheKey = Name + ":" + Width + "x" + Height;
        let Image = SurfaceCache.get(CacheKey);
        if (!Image) {
            Image = RenderSurface(Definition, Width, Height);
            if (!Image) return "";
            SurfaceCache.set(CacheKey, Image);
        }
        return Image;
    }

    function MeasureSurface(Element) {
        const Rect = Element.getBoundingClientRect();
        return {
            width: Math.max(320, Math.min(1920, Math.round(Element.clientWidth || Rect.width || 1280))),
            height: Math.max(120, Math.min(1600, Math.round(Element.clientHeight || Rect.height || 900)))
        };
    }

    function PaintSurface(Element) {
        const Name = String(Element.dataset.storyGradientSurface || "").trim().toLowerCase();
        const Definition = SurfaceRegistry.get(Name);
        if (!Definition) return false;
        const Size = MeasureSurface(Element);
        const CacheKey = Name + ":" + Size.width + "x" + Size.height;
        const Image = GetSurfaceImage(Name, Size.width, Size.height);
        if (!Image) return false;

        if (Name.startsWith("scene-background-")) {
            Element.style.setProperty(
                "--SceneBackground",
                'url("' + Image + '") center center / 100% 100% no-repeat',
                "important"
            );
        } else {
            Element.style.setProperty("background-color", Definition.backgroundColor || "transparent", "important");
            Element.style.setProperty("background-image", 'url("' + Image + '")', "important");
            Element.style.setProperty("background-repeat", "no-repeat", "important");
            Element.style.setProperty("background-position", "center center", "important");
            Element.style.setProperty("background-size", "100% 100%", "important");
            Element.style.setProperty("background-attachment", "scroll", "important");
        }

        Element.dataset.storyGradientSurfaceReady = "true";
        Element.dataset.storyGradientSurfaceSize = CacheKey;
        TagGradientElement(Element);
        if (SurfaceResizeObserver && !ObservedSurfaces.has(Element)) {
            SurfaceResizeObserver.observe(Element);
            ObservedSurfaces.add(Element);
        }
        return true;
    }

    function ApplySceneVignette() {
        if (SceneVignetteApplied) return;
        const Vignette = GetSurfaceImage("scene-vignette", 1600, 900);
        const FailureOverlay = GetSurfaceImage("scene-failure-overlay", 1600, 900);
        if (!Vignette || !FailureOverlay) return;
        Root.style.setProperty(
            "--story-gradient-token-058",
            'url("' + Vignette + '") center center / 100% 100% no-repeat'
        );
        Root.style.setProperty(
            "--story-gradient-token-070",
            'url("' + FailureOverlay + '") center center / 100% 100% no-repeat'
        );
        SceneVignetteApplied = true;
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

    function ApplySurfaces() {
        // Gameplay surfaces stay on their native CSS gradient tokens. The
        // automatic canvas-to-PNG surface painter can resize/repaint .GameScene
        // and .SceneAtmosphere while room state, votes, and viewport layout
        // update, which flashes the scene and can look like the whole page is
        // repainting. Keep GlobalModule's theme registry, backdrop, and gradient
        // tagging active; skip only this per-surface raster pass on gameplay.
        if (document.body?.classList.contains("GamePage")) return;

        const Targets = document.querySelectorAll(
            "[data-story-gradient-surface], .StorySocialChat, .StorySocialChatView, " +
            ".ChapterGameHeader, .StageMapArea, .GameScene, .SceneAtmosphere"
        );

        Targets.forEach(Element => {
            const AutoName = GetAutomaticSurfaceName(Element);
            if (Element.dataset.storyGradientSurfaceAuto === "true") {
                if (AutoName && Element.dataset.storyGradientSurface !== AutoName) {
                    Element.dataset.storyGradientSurface = AutoName;
                    delete Element.dataset.storyGradientSurfaceSize;
                }
            } else if (!Element.dataset.storyGradientSurface && AutoName) {
                Element.dataset.storyGradientSurface = AutoName;
                Element.dataset.storyGradientSurfaceAuto = "true";
            }

            const Name = String(Element.dataset.storyGradientSurface || "").trim().toLowerCase();
            if (!Name) return;

            if (
                Name.startsWith("scene-background-")
                || Name.startsWith("scene-atmosphere-")
            ) ApplySceneVignette();

            const Size = MeasureSurface(Element);
            const CacheKey = Name + ":" + Size.width + "x" + Size.height;
            if (Element.dataset.storyGradientSurfaceSize !== CacheKey) PaintSurface(Element);

            if (SurfaceResizeObserver && !ObservedSurfaces.has(Element)) {
                SurfaceResizeObserver.observe(Element);
                ObservedSurfaces.add(Element);
            }
        });
    }


    // Snapshot each page's computed CSS gradients without redefining their colours.
    const CssGradientCache = new Map();
    const CssGradientStates = new WeakMap();
    const CssGradientProperties = ["background-image","background-color","background-repeat","background-position","background-size","background-attachment","background-blend-mode"];
    let CssGradientResizeObserver = null;
    let CssGradientScanQueued = false;

    // Small auth controls use simple linear gradients. Rasterize those directly
    // to canvas synchronously so the first visible frame is already the cached
    // surface; the SVG/Image route below remains the fallback for complex CSS.
    function SplitCssGradientArguments(Value) {
        const Parts = [];
        let Depth = 0;
        let Start = 0;
        for (let Index = 0; Index < Value.length; Index++) {
            const Character = Value[Index];
            if (Character === "(") Depth++;
            else if (Character === ")") Depth = Math.max(0, Depth - 1);
            else if (Character === "," && Depth === 0) {
                Parts.push(Value.slice(Start, Index).trim());
                Start = Index + 1;
            }
        }
        Parts.push(Value.slice(Start).trim());
        return Parts.filter(Boolean);
    }

    function ParseCssGradientAngle(Value) {
        const Text = String(Value || "").trim().toLowerCase();
        if (!Text) return 180;
        const Direction = {
            "to top": 0,
            "to right": 90,
            "to bottom": 180,
            "to left": 270,
            "to top right": 45,
            "to right top": 45,
            "to bottom right": 135,
            "to right bottom": 135,
            "to bottom left": 225,
            "to left bottom": 225,
            "to top left": 315,
            "to left top": 315
        };
        if (Object.prototype.hasOwnProperty.call(Direction, Text)) return Direction[Text];
        const Match = Text.match(/^(-?(?:\d+\.?\d*|\.\d+))(deg|rad|grad|turn)$/);
        if (!Match) return null;
        const NumberValue = Number(Match[1]);
        switch (Match[2]) {
            case "deg": return NumberValue;
            case "rad": return NumberValue * 180 / Math.PI;
            case "grad": return NumberValue * 0.9;
            case "turn": return NumberValue * 360;
            default: return null;
        }
    }

    function RenderSimpleCssGradientSync(Style, Width, Height) {
        const ImageValue = String(Style?.backgroundImage || "").trim();
        const LinearMatch = ImageValue.match(/^linear-gradient\((.*)\)$/i);
        const RadialMatch = ImageValue.match(/^radial-gradient\((.*)\)$/i);
        if ((!LinearMatch && !RadialMatch) || /repeating-|url\s*\(/i.test(ImageValue)) return "";

        const Parts = SplitCssGradientArguments((LinearMatch || RadialMatch)[1]);
        if (Parts.length < 2) return "";

        let Angle = 180;
        const IsLinear = Boolean(LinearMatch);
        if (IsLinear) {
            if (/^(?:to\s+|[-+\d.]+(?:deg|rad|grad|turn)$)/i.test(Parts[0])) {
                Angle = ParseCssGradientAngle(Parts.shift());
                if (Angle === null) return "";
            }
        } else {
            // The Home hero glow uses a centered, farthest-corner circle.
            // Keep this parser deliberately narrow rather than approximating
            // an arbitrary ellipse or an off-center CSS radial gradient.
            const RadialShape = Parts[0].trim().toLowerCase();
            if (!/^circle(?:\s+farthest-corner)?(?:\s+at\s+(?:center(?:\s+center)?|50%\s+50%))?$/.test(RadialShape)) return "";
            Parts.shift();
        }

        const Stops = Parts.map(Part => {
            const CleanPositionMatch = Part.match(/^(.*?)(?:\s+(-?(?:\d+\.?\d*|\.\d+)%)\s*)$/);
            return {
                color: (CleanPositionMatch ? CleanPositionMatch[1] : Part).trim(),
                offset: CleanPositionMatch ? Math.max(0, Math.min(1, Number(CleanPositionMatch[2].slice(0, -1)) / 100)) : null
            };
        });
        if (Stops.length < 2 || Stops.some(Stop => !Stop.color)) return "";

        if (Stops[0].offset === null) Stops[0].offset = 0;
        if (Stops[Stops.length - 1].offset === null) Stops[Stops.length - 1].offset = 1;
        for (let Index = 0; Index < Stops.length; Index++) {
            if (Stops[Index].offset !== null) continue;
            let Next = Index + 1;
            while (Next < Stops.length && Stops[Next].offset === null) Next++;
            let Previous = Index - 1;
            while (Previous >= 0 && Stops[Previous].offset === null) Previous--;
            if (Previous < 0 || Next >= Stops.length) return "";
            const Start = Stops[Previous].offset;
            const End = Stops[Next].offset;
            Stops[Index].offset = Start + (End - Start) * ((Index - Previous) / (Next - Previous));
        }

        try {
            const Canvas = document.createElement("canvas");
            Canvas.width = Math.max(1, Math.round(Width));
            Canvas.height = Math.max(1, Math.round(Height));
            const Context = Canvas.getContext("2d", { alpha: true });
            if (!Context) return "";

            if (Style.backgroundColor && Style.backgroundColor !== "rgba(0, 0, 0, 0)") {
                Context.fillStyle = Style.backgroundColor;
                Context.fillRect(0, 0, Canvas.width, Canvas.height);
            }

            const CenterX = Canvas.width / 2;
            const CenterY = Canvas.height / 2;
            let Gradient;
            if (IsLinear) {
                const Radians = Angle * Math.PI / 180;
                const DirectionX = Math.sin(Radians);
                const DirectionY = -Math.cos(Radians);
                const HalfLength = (Math.abs(Canvas.width * DirectionX) + Math.abs(Canvas.height * DirectionY)) / 2;
                Gradient = Context.createLinearGradient(
                    CenterX - DirectionX * HalfLength,
                    CenterY - DirectionY * HalfLength,
                    CenterX + DirectionX * HalfLength,
                    CenterY + DirectionY * HalfLength
                );
            } else {
                const Radius = Math.max(
                    Math.hypot(CenterX, CenterY),
                    Math.hypot(Canvas.width - CenterX, CenterY),
                    Math.hypot(CenterX, Canvas.height - CenterY),
                    Math.hypot(Canvas.width - CenterX, Canvas.height - CenterY)
                );
                Gradient = Context.createRadialGradient(CenterX, CenterY, 0, CenterX, CenterY, Math.max(1, Radius));
            }
            Stops.forEach(Stop => Gradient.addColorStop(Stop.offset, Stop.color));
            Context.fillStyle = Gradient;
            Context.fillRect(0, 0, Canvas.width, Canvas.height);
            return Canvas.toDataURL("image/png");
        } catch {
            return "";
        }
    }
    function IsCssGradientImage(Value) {
        return /(?:repeating-)?(?:linear|radial|conic)-gradient\s*\(/i.test(String(Value || ""));
    }
    function EscapeCssXml(Value) {
        return String(Value || "").replace(/&/g,"&amp;").replace(/"/g,"&quot;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
    }
    function GetCssGradientSignature(Style) {
        return [Style.backgroundImage,Style.backgroundColor,Style.backgroundRepeat,Style.backgroundPosition,Style.backgroundSize,Style.backgroundOrigin,Style.backgroundClip,Style.backgroundBlendMode,Style.backgroundAttachment].join("\u001f");
    }
    function MeasureCssGradient(Element) {
        const Rect=Element.getBoundingClientRect();
        const IsRoot=Element===Root;
        const Width=IsRoot?(Root.clientWidth||Rect.width||1280):(Element.clientWidth||Rect.width||1);
        const Height=IsRoot?Math.max(Root.clientHeight||0,Root.scrollHeight||0,document.body?.scrollHeight||0,Rect.height||1):(Element.clientHeight||Rect.height||1);
        return {width:Math.max(1,Math.min(2048,Math.round(Width))),height:Math.max(1,Math.min(IsRoot?4096:2048,Math.round(Height)))};
    }
    function RenderCssGradient(Style,Width,Height) {
        const Properties=[
            ["background-color",Style.backgroundColor],["background-image",Style.backgroundImage],
            ["background-repeat",Style.backgroundRepeat],["background-position",Style.backgroundPosition],
            ["background-size",Style.backgroundSize],["background-origin",Style.backgroundOrigin],
            ["background-clip",Style.backgroundClip],["background-blend-mode",Style.backgroundBlendMode],
            ["background-attachment",Style.backgroundAttachment]
        ];
        const InlineStyle=Properties.map(([Name,Value])=>Name+":"+EscapeCssXml(Value)+";").join("");
        const Svg='<svg xmlns="http://www.w3.org/2000/svg" width="'+Width+'" height="'+Height+'" viewBox="0 0 '+Width+" "+Height+'"><foreignObject x="0" y="0" width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml" style="display:block;box-sizing:border-box;margin:0;padding:0;border:0;width:'+Width+"px;height:"+Height+"px;"+InlineStyle+'"></div></foreignObject></svg>';
        return new Promise(resolve=>{
            const Image=new window.Image();
            Image.onload=()=>{
                try{
                    const Canvas=document.createElement("canvas");Canvas.width=Width;Canvas.height=Height;
                    const Context=Canvas.getContext("2d",{alpha:true});if(!Context)return resolve("");
                    Context.drawImage(Image,0,0,Width,Height);resolve(Canvas.toDataURL("image/png"));
                }catch(Error){resolve("");}
            };
            Image.onerror=()=>resolve("");
            Image.src="data:image/svg+xml;charset=utf-8,"+encodeURIComponent(Svg);
        });
    }
    function GetCssGradientImage(Style,Width,Height,Signature) {
        const Key=Signature+"\u001e"+Width+"x"+Height;
        let Pending=CssGradientCache.get(Key);
        if(Pending){
            // Small LRU cache: keep active gradients hot without retaining every
            // historical viewport size after a user resizes the browser.
            CssGradientCache.delete(Key);
            CssGradientCache.set(Key,Pending);
        } else {
            Pending=RenderCssGradient(Style,Width,Height);
            CssGradientCache.set(Key,Pending);
            while(CssGradientCache.size>192){
                const OldestKey=CssGradientCache.keys().next().value;
                CssGradientCache.delete(OldestKey);
            }
            Pending.then(Image=>{
                if(!Image&&CssGradientCache.get(Key)===Pending)CssGradientCache.delete(Key);
            });
        }
        return Pending;
    }
    function RestoreCssGradient(Element,State) {
        if(!State||!State.applied)return;
        for(const Property of CssGradientProperties){
            const Original=State.originalInline[Property];
            if(Original.value)Element.style.setProperty(Property,Original.value,Original.priority);
            else Element.style.removeProperty(Property);
        }
        State.applied=false;
    }
    function SetCssGradientImage(Element,State,Image,Signature,Key) {
        Element.style.setProperty("background-image",'url("'+Image+'")',"important");
        Element.style.setProperty("background-color","transparent","important");
        Element.style.setProperty("background-repeat","no-repeat","important");
        Element.style.setProperty("background-position","0 0","important");
        Element.style.setProperty("background-size","100% 100%","important");
        Element.style.setProperty("background-attachment","scroll","important");
        Element.style.setProperty("background-blend-mode","normal","important");
        State.appliedInline={};
        for(const Property of CssGradientProperties){
            State.appliedInline[Property]={
                value:Element.style.getPropertyValue(Property),
                priority:Element.style.getPropertyPriority(Property)
            };
        }
        State.applied=true;State.signature=Signature;State.cacheKey=Key;State.image=Image;
        Element.dataset.storyGradientRendered = "global-module";
        if(CssGradientResizeObserver&&!State.observed){CssGradientResizeObserver.observe(Element);State.observed=true;}
    }
    function ApplyCssGradientImage(Element,State,Image,Signature,Key,Request) {
        if(!Image||State.request!==Request||!Element.isConnected)return;

        // A data URL is not guaranteed to be decoded just because canvas.toDataURL()
        // returned it. Keep the native CSS gradient (or the previous cached PNG)
        // visible until the browser confirms this replacement image is decoded.
        // This prevents a transparent/white frame during the CSS-to-PNG handoff.
        const CommitDecodedImage=()=>{
            if(State.request!==Request||!Element.isConnected)return;
            const CurrentSignature=GetCssGradientSignature(window.getComputedStyle(Element));
            // During a refresh the previous PNG remains visible. The pending
            // signature authorizes the decoded replacement to take its place.
            if(CurrentSignature!==Signature&&State.pendingSignature!==Signature)return;
            SetCssGradientImage(Element,State,Image,Signature,Key);
            State.decodedImage=Image;
            if(State.pendingSignature===Signature)State.pendingSignature="";
        };

        // Keep native CSS visible until the exact browser-rendered snapshot
        // is decoded on both home and auth pages. On auth this prevents the
        // colour shift/flicker caused by the first live-CSS-to-image handoff.
        const NeedsDecodeGate = document.body?.dataset.storyGradientTheme === "home"
            || document.body?.classList.contains("AccountPage");
        if(!NeedsDecodeGate){
            CommitDecodedImage();
            return;
        }

        if(State.decodedImage===Image){
            CommitDecodedImage();
            return;
        }

        const DecodeProbe=new window.Image();
        DecodeProbe.src=Image;
        if(typeof DecodeProbe.decode==="function"){
            DecodeProbe.decode().then(CommitDecodedImage).catch(()=>{
                if(State.request!==Request||!Element.isConnected)return;
                // Failed snapshots must never replace the still-correct native
                // gradient with a broken URL. Restore any stale cached frame.
                if(State.applied)RestoreCssGradient(Element,State);
                State.pendingSignature="";
                State.signature="";
                State.cacheKey="";
                State.image="";
                State.decodedImage="";
                delete Element.dataset.storyGradientRendered;
            });
            return;
        }

        DecodeProbe.onload=CommitDecodedImage;
        DecodeProbe.onerror=()=>{
            if(State.request!==Request||!Element.isConnected)return;
            if(State.applied)RestoreCssGradient(Element,State);
            State.pendingSignature="";
            State.signature="";
            State.cacheKey="";
            State.image="";
            State.decodedImage="";
            delete Element.dataset.storyGradientRendered;
        };
    }
    function IsLiveMultiplayerPage() {
        const Body = document.body;
        return Boolean(Body?.classList.contains("MultiplayerPage"))
            || Boolean(Body?.classList.contains("GamePage") &&
                new URLSearchParams(window.location.search || "").get("room"));
    }

    function ApplyCssGradientToElement(Element, Force = false) {
        if(!Element||Element.nodeType!==1||!Element.isConnected)return;
        // Cloudflare injects and resizes its challenge iframe after first paint.
        // Keep the verification overlay on native rendering and out of the
        // gradient PNG cache so widget updates cannot repaint the lobby card.
        if(Element.closest(".RoomSecurityOverlay, .RoomSecurityDialog, .RoomSecurityWidget, #RoomTurnstileWidget")) {
            const ExistingState=CssGradientStates.get(Element);
            if(ExistingState){
                ExistingState.request++;
                RestoreCssGradient(Element,ExistingState);
                if(ExistingState.observed&&CssGradientResizeObserver)CssGradientResizeObserver.unobserve(Element);
                CssGradientStates.delete(Element);
            }
            delete Element.dataset.storyGradientRendered;
            return;
        }
        // Only multiplayer/game submenus need deferred snapshots. Preserve the
        // existing home/auth behavior, including intentionally hidden badges.
        if(IsLiveMultiplayerPage() && typeof Element.getClientRects === "function"
            && Element.getClientRects().length === 0)return;

        // Keep the home page and shared page backdrop on native CSS gradients.
        // Per-element PNG caching is reserved for secondary routes that benefit
        // from it; the home screen has many visible surfaces and should not swap
        // renderers after first paint.
        // Live chat content changes on every message and while composing. Keep these
        // surfaces on native CSS so cache restore/rasterize work cannot flash the page.
        const IsLiveChatSurface = Boolean(Element.closest(
            ".ChatPanelBody, .ChatMessages, .ChatMessage, .ChatForm, .StoryBotComposer, .StoryBotInputSlot"
        ));
        if (!IsCssGradientCachePage() || IsLiveChatSurface) {
            const ExistingState=CssGradientStates.get(Element);
            if (ExistingState) {
                ExistingState.request++;
                RestoreCssGradient(Element,ExistingState);
                if(ExistingState.observed&&CssGradientResizeObserver) {
                    CssGradientResizeObserver.unobserve(Element);
                }
                CssGradientStates.delete(Element);
            }
            delete Element.dataset.storyGradientRendered;
            return;
        }

        // Navigation controls must keep their native CSS gradients. Rasterizing
        // these small interactive surfaces changes their colour rendering and
        // can desynchronize normal/hover states. Restore any previous cache if a
        // dynamic component becomes a back button after its first render.
        if(Element.matches(".IconBackButton, .IconNavButton, .GameBackButton, [data-story-back]")){
            const ExistingState=CssGradientStates.get(Element);
            if(ExistingState){
                ExistingState.request++;
                RestoreCssGradient(Element,ExistingState);
                if(ExistingState.observed&&CssGradientResizeObserver){
                    CssGradientResizeObserver.unobserve(Element);
                }
                CssGradientStates.delete(Element);
            }
            delete Element.dataset.storyGradientRendered;
            return;
        }

        // The fixed page backdrop must stay as a native CSS background.
        // Rasterizing it to a document-sized image would introduce scroll seams.
        if(Element.id === "StoryGlobalGradientBackdrop") return;
        let State=CssGradientStates.get(Element);
        if(!State){
            const OriginalInline={};
            for(const Property of CssGradientProperties)OriginalInline[Property]={value:Element.style.getPropertyValue(Property),priority:Element.style.getPropertyPriority(Property)};
            State={originalInline:OriginalInline,appliedInline:null,applied:false,observed:false,request:0,signature:"",cacheKey:"",image:"",pendingSignature:"",interactionState:""};
            CssGradientStates.set(Element,State);
        }
        // Keep an already-cached gradient in place during unrelated DOM updates.
        // Only refresh it when forced or when its measured dimensions change.
        if(!Force&&State.applied){
            const Size=MeasureCssGradient(Element);
            if(State.cacheKey.endsWith("\u001e"+Size.width+"x"+Size.height))return;
        }
        const PreviousCache=State.applied&&State.image
            ? {image:State.image,signature:State.signature,cacheKey:State.cacheKey}
            : null;
        RestoreCssGradient(Element,State);
        State.request++;
        const Request=State.request;
        const Style=window.getComputedStyle(Element);
        const BackgroundImage=String(Style.backgroundImage||"");
        if(!IsCssGradientImage(BackgroundImage)||/url\s*\(/i.test(BackgroundImage)||String(Style.backgroundClip||"").toLowerCase().includes("text")){
            State.signature="";State.cacheKey="";State.image="";State.pendingSignature="";
            delete Element.dataset.storyGradientRendered;
            return;
        }
        const Size=MeasureCssGradient(Element);
        const Signature=GetCssGradientSignature(Style);
        const Key=Signature+"\u001e"+Size.width+"x"+Size.height;
        if(PreviousCache&&PreviousCache.signature===Signature&&PreviousCache.cacheKey===Key){
            ApplyCssGradientImage(Element,State,PreviousCache.image,Signature,Key,Request);
            return;
        }

        // Home and auth surfaces use the browser's own CSS renderer below.
        // Auth gradients remain native until their exact image snapshot decodes.

        State.pendingSignature=Signature;
        // Keep the previous image on screen until the replacement is ready. This
        // prevents a visible gradient -> blank/live CSS -> PNG flash on UI changes.
        if(PreviousCache){
            SetCssGradientImage(Element,State,PreviousCache.image,PreviousCache.signature,PreviousCache.cacheKey);
            State.pendingSignature=Signature;
        }
        GetCssGradientImage(Style,Size.width,Size.height,Signature).then(Image=>ApplyCssGradientImage(Element,State,Image,Signature,Key,Request));
    }
    function ApplyCssGradientTree(Element, Force = false) {
        if(!Element||Element.nodeType!==1)return;
        ApplyCssGradientToElement(Element, Force);
        Element.querySelectorAll("*").forEach(Child=>ApplyCssGradientToElement(Child, Force));
    }
    function CaptureExternalCssGradientInline(Element,State) {
        if(!Element||!State)return false;
        let Changed=false;
        for(const Property of CssGradientProperties){
            const Current={
                value:Element.style.getPropertyValue(Property),
                priority:Element.style.getPropertyPriority(Property)
            };
            const EngineValue=State.appliedInline?.[Property];
            if(!EngineValue||Current.value!==EngineValue.value||Current.priority!==EngineValue.priority){
                // Only adopt the property that actually changed. Other properties
                // may still contain our raster overrides and must retain their
                // pre-render inline values for a clean restore.
                State.originalInline[Property]=Current;
                Changed=true;
            }
        }
        return Changed;
    }
    function RefreshCssGradientMutationRecords(Records) {
        if (!IsCssGradientCachePage()) return;
        for(const Record of Records){
            if(Record.type==="childList"){
                for(const Added of Record.addedNodes){
                    if(Added.nodeType===1)ApplyCssGradientTree(Added);
                }
                if(Record.removedNodes.length)ApplyCssGradientToElement(Record.target,true);
            }else if(Record.type==="attributes"){
                if(Record.attributeName==="style"){
                    const State=CssGradientStates.get(Record.target);
                    if(State){
                        const Changed=CaptureExternalCssGradientInline(Record.target,State);
                        // Ignore style mutations produced by our own cached PNG.
                        if(State.applied&&!Changed)continue;
                    }
                }
                if(Record.attributeName==="class") {
                    // Showing a hidden room panel or game submenu changes the
                    // geometry of every nested card. Reconcile the complete
                    // subtree in the GlobalModule engine, not just its parent.
                    ApplyCssGradientTree(Record.target, true);
                } else {
                    ApplyCssGradientToElement(Record.target, true);
                }
            }
        }
    }
    function IsCssGradientCachePage() {
        const Body = document.body;
        const IsShellHost = Boolean(document.getElementById("StoryShellRoot"));
        const IsHomePage = Body?.dataset.storyGradientTheme === "home";
        const IsGameplayPage = Body?.classList.contains("GamePage");
        // Gameplay must keep native CSS gradients. Rasterizing them to PNGs and
        // swapping cached backgrounds on pointer/focus events caused visible
        // flashes when players clicked sentences or focused the game chat.
        // The theme registry, gradient tags, surfaces, and global backdrop
        // remain active; only the per-element CSS-to-PNG cache is skipped.
        return Boolean(Body) && !IsShellHost && !IsHomePage && !IsGameplayPage;
    }
    let CssGradientScanForceQueued = false;
    function ApplyCssGradientCaches(Force = false) {
        if(!IsCssGradientCachePage())return;
        const PageBody=document.body;
        // Multiplayer keeps the real CSS background on <html>; snapshot only its actual UI surfaces.
        // The page canvas is handled by the dedicated fixed backdrop. Rasterize
        // only actual page surfaces so document height and scroll never resize it.
        const Elements=[PageBody,...PageBody.querySelectorAll("*")];
        Elements.forEach(Element=>ApplyCssGradientToElement(Element,Force));
    }
    function ScheduleCssGradientCacheScan(Force = false) {
        if(!IsCssGradientCachePage())return;
        if(Force)CssGradientScanForceQueued=true;
        if(CssGradientScanQueued)return;
        CssGradientScanQueued=true;
        window.requestAnimationFrame(()=>{
            const ForceScan=CssGradientScanForceQueued;
            CssGradientScanForceQueued=false;
            CssGradientScanQueued=false;
            ApplyCssGradientCaches(ForceScan);
        });
    }
    function RefreshCssGradientEventSurfaces(Event) {
        if (!IsCssGradientCachePage()) return;
        // Focus/hover events inside chat must not repaint cached ancestor panels.
        const EventElement = StartElement => StartElement && StartElement.nodeType === 1
            ? StartElement : StartElement?.parentElement;
        const ChatInteractionSelector = ".ChatPanelBody, .ChatMessages, .ChatMessage, .ChatForm, .StoryBotComposer, .StoryBotInputSlot";
        if ([EventElement(Event.target), EventElement(Event.relatedTarget)]
            .some(Element => Element?.closest?.(ChatInteractionSelector))) return;

        const Seen = new Set();
        for (const Start of [Event.target, Event.relatedTarget]) {
            let Element = Start && Start.nodeType === 1 ? Start : Start?.parentElement;
            while (Element && Element !== document.body.parentElement) {
                if (!Seen.has(Element)) {
                    Seen.add(Element);
                    const State = CssGradientStates.get(Element);
                    const InteractionState = (Element.matches(":hover") ? "hover" : "")
                        + "|"
                        + ((Element.matches(":focus") || Element.matches(":focus-within")) ? "focus" : "");

                    if (!State) {
                        ApplyCssGradientToElement(Element, true);
                    } else if (State.interactionState !== InteractionState) {
                        const PreviousCache = State.image && State.signature
                            ? {
                                image: State.image,
                                signature: State.signature,
                                cacheKey: State.cacheKey
                            }
                            : null;

                        // Restore the native CSS in this same event turn before
                        // reading its signature. If focus/hover only changed a
                        // border or shadow, reuse the exact cached background
                        // instead of rebuilding it and flashing the page.
                        if (State.applied) RestoreCssGradient(Element, State);
                        const Signature = GetCssGradientSignature(window.getComputedStyle(Element));
                        State.interactionState = InteractionState;

                        if (PreviousCache && Signature === PreviousCache.signature) {
                            const Request = ++State.request;
                            State.pendingSignature = "";
                            ApplyCssGradientImage(
                                Element,
                                State,
                                PreviousCache.image,
                                PreviousCache.signature,
                                PreviousCache.cacheKey,
                                Request
                            );
                        } else if (State.pendingSignature !== Signature) {
                            ApplyCssGradientToElement(Element, true);
                        }
                    }
                }
                Element = Element.parentElement;
            }
        }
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

    // Page-level gradients remain in the shared CSS registry; large scrolling
    // surfaces are rasterized once per size and reused from the cache above.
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

    function SetTheme(Name) {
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
            return true;
        }

        const ThemeIsUnchanged = Root.dataset.storyGradient === Key &&
            Properties.every(([Property, Value]) => Root.style.getPropertyValue(Property) === Value);
        if (ThemeIsUnchanged) return true;

        Root.dataset.storyGradient = Key;
        for (const [Property, Value] of Properties) {
            if (Root.style.getPropertyValue(Property) !== Value) {
                Root.style.setProperty(Property, Value);
            }
        }
        return true;
    }

    function ApplyTheme() {
        return SetTheme(DetectTheme());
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
        return Backdrop;
    }

    // Automatically tag every element and pseudo-element whose computed
    // background uses a registered token or a custom CSS gradient. This keeps
    // the module discoverable without maintaining a selector list per page.
    const GradientTagRegistry = new Map();
    const GradientTagAttributes = [
        ["background", "data-story-gradient"],
        ["before", "data-story-gradient-before"],
        ["after", "data-story-gradient-after"]
    ];

    function GradientTagName(Property) {
        if (Property.startsWith("--story-gradient-token-")) return Property.slice("--story-gradient-".length);
        if (Property.startsWith("--story-theme-image-")) return "theme-" + Property.slice("--story-theme-image-".length);
        if (Property.startsWith("--story-gradient-")) return Property.slice("--story-gradient-".length);
        return Property;
    }

    function BuildGradientTagRegistry() {
        GradientTagRegistry.clear();
        const Style = window.getComputedStyle(Root);
        const Properties = [];
        for (let Index = 1; Index <= 999; Index += 1) {
            Properties.push("--story-gradient-token-" + String(Index).padStart(3, "0"));
        }
        Properties.push(
            "--story-theme-image-parchment", "--story-theme-image-paper",
            "--story-theme-image-social", "--story-theme-image-account",
            "--story-theme-image-levels", "--story-theme-image-think",
            "--story-gradient-volume-track", "--story-gradient-volume-track-hover",
            "--story-gradient-dev-open-button", "--story-gradient-dev-open-button-hover",
            "--story-gradient-dev-header", "--story-gradient-dev-mark",
            "--story-gradient-dev-room-selected", "--story-gradient-auth-backdrop-highlight",
            "--story-gradient-auth-backdrop-base", "--story-gradient-mobile-dock-button",
            "--story-gradient-mobile-dock-active"
        );

        // CSS custom properties retain var(--colour) references, while an
        // element's computed background-image contains resolved colours. Probe
        // each token through background-image so both forms share one registry.
        const Probe = document.createElement("div");
        Probe.style.cssText = "position:absolute;left:-10000px;top:-10000px;width:1px;height:1px;visibility:hidden;pointer-events:none;";
        Root.appendChild(Probe);

        for (const Property of Properties) {
            const RawValue = String(Style.getPropertyValue(Property) || "").trim();
            Probe.style.setProperty("background-image", "var(" + Property + ")", "important");
            const ResolvedValue = String(window.getComputedStyle(Probe).backgroundImage || "").trim();
            Probe.style.removeProperty("background-image");
            const TagName = GradientTagName(Property);

            for (const Value of new Set([RawValue, ResolvedValue])) {
                if (!IsCssGradientImage(Value)) continue;
                const Names = GradientTagRegistry.get(Value) || [];
                if (!Names.includes(TagName)) Names.push(TagName);
                GradientTagRegistry.set(Value, Names);
            }
        }
        Probe.remove();
    }

    function GetGradientTag(Value) {
        const Image = String(Value || "").trim();
        if (!IsCssGradientImage(Image)) return "";
        const Exact = GradientTagRegistry.get(Image);
        if (Exact?.length) return Array.from(new Set(Exact)).join(" ");

        const Matches = [];
        for (const [Gradient, Names] of GradientTagRegistry) {
            if (Gradient && Image.includes(Gradient)) Matches.push(...Names);
        }
        return Matches.length ? Array.from(new Set(Matches)).join(" ") : "custom";
    }

    function SetGradientTag(Element, Attribute, Value) {
        const Current = Element.getAttribute(Attribute) || "";
        if (Value) {
            if (Current !== Value) Element.setAttribute(Attribute, Value);
        } else if (Current) {
            Element.removeAttribute(Attribute);
        }
    }

    function TagGradientElement(Element) {
        if (!Element || Element.nodeType !== 1) return;
        const Style = window.getComputedStyle(Element);
        const CachedGradientState = CssGradientStates.get(Element);
        const CachedGradientImage = CachedGradientState?.applied && CachedGradientState.signature
            ? CachedGradientState.signature.split("\u001f", 1)[0] : "";
        const SurfaceName = Element.dataset.storyGradientSurfaceReady === "true"
            ? String(Element.dataset.storyGradientSurface || "").trim().toLowerCase() : "";

        const ExistingOwnTag = String(Element.getAttribute("data-story-gradient") || "").trim();
        const ComputedOwnTag = GetGradientTag(Style.backgroundImage)
            || GetGradientTag(CachedGradientImage);
        const OwnTag = (ComputedOwnTag && ComputedOwnTag !== "custom" ? ComputedOwnTag : "")
            || ExistingOwnTag
            || (SurfaceName ? "surface-" + SurfaceName : "")
            || ComputedOwnTag;

        const BeforeStyle = window.getComputedStyle(Element, "::before");
        const ExistingBeforeTag = String(Element.getAttribute("data-story-gradient-before") || "").trim();
        const ComputedBeforeTag = BeforeStyle.content !== "none" && BeforeStyle.display !== "none"
            ? GetGradientTag(BeforeStyle.backgroundImage) : "";
        const BeforeTag = (ComputedBeforeTag && ComputedBeforeTag !== "custom" ? ComputedBeforeTag : "")
            || ExistingBeforeTag
            || ComputedBeforeTag;

        const AfterStyle = window.getComputedStyle(Element, "::after");
        const ExistingAfterTag = String(Element.getAttribute("data-story-gradient-after") || "").trim();
        const ComputedAfterTag = AfterStyle.content !== "none" && AfterStyle.display !== "none"
            ? GetGradientTag(AfterStyle.backgroundImage) : "";
        const AfterTag = (ComputedAfterTag && ComputedAfterTag !== "custom" ? ComputedAfterTag : "")
            || ExistingAfterTag
            || ComputedAfterTag;

        SetGradientTag(Element, "data-story-gradient", OwnTag);
        SetGradientTag(Element, "data-story-gradient-before", BeforeTag);
        SetGradientTag(Element, "data-story-gradient-after", AfterTag);
        const Managed = Boolean(OwnTag || BeforeTag || AfterTag);
        SetGradientTag(Element, "data-story-gradient-managed", Managed ? "global-module" : "");
    }

    function TagGradientTree(Element = Root) {
        if (!Element || Element.nodeType !== 1) return 0;
        let Count = 0;
        TagGradientElement(Element);
        if (Element.hasAttribute("data-story-gradient-managed")) Count += 1;
        Element.querySelectorAll("*").forEach(Child => {
            TagGradientElement(Child);
            if (Child.hasAttribute("data-story-gradient-managed")) Count += 1;
        });
        return Count;
    }

    function RefreshGradientTagsFromMutation(Records) {
        for (const Record of Records) {
            if (Record.type === "childList") {
                for (const Added of Record.addedNodes) {
                    if (Added.nodeType === 1) TagGradientTree(Added);
                }
            } else if (Record.type === "attributes") {
                if (Record.target === document.body) TagGradientTree(Root);
                else TagGradientElement(Record.target);
            }
        }
    }

    function RefreshGradientTagsFromEvent(Event) {
        let Element = Event.target && Event.target.nodeType === 1
            ? Event.target : Event.target?.parentElement;
        while (Element) {
            TagGradientElement(Element);
            if (Element === document.body) break;
            Element = Element.parentElement;
        }
        TagGradientElement(Root);
    }

    window.GlobalModule = Object.freeze({
        version: "1.5.8",
        gradients: Object.freeze({
            registerTheme: RegisterTheme,
            setTheme: SetTheme,
            apply: ApplyTheme,
            detectTheme: DetectTheme,
            getTheme: () => Root.dataset.storyGradient || "",
            themes: () => Array.from(Registry.keys()),
            registerSurface: RegisterSurface,
            applySurfaces: ApplySurfaces,
            surfaceThemes: () => Array.from(SurfaceRegistry.keys()),
            tag: TagGradientTree,
            taggedElements: () => document.querySelectorAll('[data-story-gradient-managed="global-module"]').length,
            rasterizedElements: () => document.querySelectorAll('[data-story-gradient-rendered="global-module"]').length
        })
    });

    if (typeof ResizeObserver === "function") {
        SurfaceResizeObserver = new ResizeObserver(Entries => {
            for (const Entry of Entries) {
                const Element = Entry.target;
                const Size = MeasureSurface(Element);
                const Name = String(Element.dataset.storyGradientSurface || "").trim().toLowerCase();
                const CacheKey = Name + ":" + Size.width + "x" + Size.height;
                if (Name && Element.dataset.storyGradientSurfaceSize !== CacheKey) PaintSurface(Element);
            }
        });
    }

    ApplyTheme();
    ApplySurfaces();
    EnsureGlobalGradientBackdrop();
    BuildGradientTagRegistry();
    TagGradientTree(Root);

    // Tag every static node on first paint, then tag complete newly inserted
    // subtrees on all pages. On GamePage the observer is childList-only: a new
    // chat message (including nested StoryBot content) gets every gradient tag,
    // while class/style/typing changes never trigger a page-wide style scan.
    if (typeof MutationObserver === "function" && document.body) {
        const IsGameplayPage = document.body.classList.contains("GamePage");
        const GradientTagObserver = new MutationObserver(RefreshGradientTagsFromMutation);
        GradientTagObserver.observe(document.body, IsGameplayPage
            ? { childList: true, subtree: true }
            : {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ["class", "style"]
            });
        if (!IsGameplayPage) {
            document.body.addEventListener("pointerover", RefreshGradientTagsFromEvent, true);
            document.body.addEventListener("pointerout", RefreshGradientTagsFromEvent, true);
            document.body.addEventListener("focusin", RefreshGradientTagsFromEvent, true);
            document.body.addEventListener("focusout", RefreshGradientTagsFromEvent, true);
        }
    }
    Root.dataset.storyGradientTagger = "1";

    if (IsCssGradientCachePage() && typeof ResizeObserver === "function") {
        CssGradientResizeObserver = new ResizeObserver(Entries => {
            for (const Entry of Entries) ApplyCssGradientToElement(Entry.target);
        });
    }
    if (IsCssGradientCachePage() && typeof MutationObserver === "function" && document.body) {
        // The responsive shell writes --story-ui-scale and viewport metrics to
        // :root. Those are layout values, not gradient-theme changes. Watching
        // every style mutation made a device resize force a rasterization pass
        // across the entire page, even when no gradient changed.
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
                .join("\u001f");
        }
        let CssGradientRootStyleSignature = GetCssGradientRootStyleSignature();
        const CssGradientThemeObserver = new MutationObserver(Records => {
            const ThemeMetadataChanged = Records.some(Record => Record.attributeName !== "style");
            const NextStyleSignature = GetCssGradientRootStyleSignature();
            if (!ThemeMetadataChanged && NextStyleSignature === CssGradientRootStyleSignature) return;
            CssGradientRootStyleSignature = NextStyleSignature;
            ScheduleCssGradientCacheScan(true);
        });
        CssGradientThemeObserver.observe(Root, {
            attributes: true,
            attributeFilter: ["style", "data-storybot-theme", "data-story-cosmetic"]
        });

        const CssGradientObserver = new MutationObserver(RefreshCssGradientMutationRecords);
        CssGradientObserver.observe(document.body, {
            childList: true, subtree: true, attributes: true,
            attributeFilter: ["class", "style", "aria-checked", "aria-expanded", "disabled", "data-state", "data-theme"]
        });
        document.body.addEventListener("pointerover", RefreshCssGradientEventSurfaces, true);
        document.body.addEventListener("pointerout", RefreshCssGradientEventSurfaces, true);
        document.body.addEventListener("focusin", RefreshCssGradientEventSurfaces, true);
        document.body.addEventListener("focusout", RefreshCssGradientEventSurfaces, true);
    }

    // Rasterize only on pages that opt into the per-element CSS cache.
    if (IsCssGradientCachePage()) ApplyCssGradientCaches();

    if (typeof MutationObserver === "function" && document.body
        && !document.body.classList.contains("GamePage")) {
        const SurfaceObserver = new MutationObserver(ApplySurfaces);
        SurfaceObserver.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ["data-story-gradient-surface"]
        });
    }
    if (typeof MutationObserver === "function" && document.body) {
        const ThemeObserver = new MutationObserver(ApplyTheme);
        ThemeObserver.observe(document.body, {
            attributes: true,
            attributeFilter: ["class", "data-story-gradient-theme"]
        });
    }

    window.addEventListener("resize", ApplySurfaces, { passive: true });
    if (IsCssGradientCachePage()) {
        window.addEventListener("resize", ScheduleCssGradientCacheScan, { passive: true });
    }
})();
