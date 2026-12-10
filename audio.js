const StoryAudio = (() => {
    let AudioContextInstance = null;
    let AudioUnlocked = false;
    let SoundVolume = 0.8;
    let SoundSettingsReady = false;
    let SoundsPaused = false;

    function Clamp(Value, Fallback) {
        const NumberValue = Number(Value);
        return Number.isFinite(NumberValue)
            ? Math.max(0, Math.min(1, NumberValue))
            : Fallback;
    }

    function GetContext() {
        if (!AudioUnlocked) return null;
        if (AudioContextInstance) return AudioContextInstance;

        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextClass) return null;

        try {
            AudioContextInstance = new AudioContextClass();
        } catch {
            AudioContextInstance = null;
        }

        return AudioContextInstance;
    }

    function ResumeAudio() {
        const Context = GetContext();
        if (!Context) return Promise.resolve(null);
        if (Context.state === "running") return Promise.resolve(Context);

        try {
            return Promise.resolve(Context.resume())
                .then(() => Context.state === "running" ? Context : null)
                .catch(() => null);
        } catch {
            return Promise.resolve(null);
        }
    }

    // Render the click waveform once and keep its AudioBuffer in the persistent audio host.
    // Later clicks reuse this in-memory sample; they never fetch an audio asset.
    let ClickAudioBuffer = null;
    let ClickAudioBufferContext = null;

    function GetClickAudioBuffer(Context) {
        if (ClickAudioBuffer && ClickAudioBufferContext === Context) return ClickAudioBuffer;

        try {
            const SampleRate = Context.sampleRate || 44100;
            const Duration = 0.08;
            const SampleCount = Math.max(1, Math.ceil(SampleRate * Duration));
            const Buffer = Context.createBuffer(1, SampleCount, SampleRate);
            const Samples = Buffer.getChannelData(0);
            let PrimaryPhase = 0;
            let AccentPhase = 0;

            for (let Index = 0; Index < SampleCount; Index += 1) {
                const Time = Index / SampleRate;
                const PrimaryFrequency = 760 * Math.pow(420 / 760, Time / Duration);
                const AccentActive = Time < 0.042;
                const AccentFrequency = 1180 * Math.pow(720 / 1180, Math.min(1, Time / 0.038));

                let Envelope;
                if (Time < 0.002) {
                    Envelope = 0.0001 * Math.pow(0.48 / 0.0001, Time / 0.002);
                } else if (Time < 0.022) {
                    Envelope = 0.48 * Math.pow(0.34, (Time - 0.002) / 0.02);
                } else {
                    Envelope = 0.1632 * Math.pow(0.0001 / 0.1632, (Time - 0.022) / 0.058);
                }

                const Triangle = (2 / Math.PI) * Math.asin(Math.sin(PrimaryPhase));
                const Accent = AccentActive ? Math.sin(AccentPhase) : 0;
                Samples[Index] = (Triangle + Accent) * Envelope;

                PrimaryPhase += (2 * Math.PI * PrimaryFrequency) / SampleRate;
                if (AccentActive) AccentPhase += (2 * Math.PI * AccentFrequency) / SampleRate;
            }

            ClickAudioBuffer = Buffer;
            ClickAudioBufferContext = Context;
            return Buffer;
        } catch {
            ClickAudioBuffer = null;
            ClickAudioBufferContext = null;
            return null;
        }
    }

    function DrawClickOscillators(Context) {
        if (!Context || Context.state !== "running" || SoundVolume <= 0) return false;

        const StartTime = Context.currentTime;
        const EndTime = StartTime + 0.08;
        const PrimaryTone = Context.createOscillator();
        const AccentTone = Context.createOscillator();
        const MasterGain = Context.createGain();

        PrimaryTone.type = "triangle";
        PrimaryTone.frequency.setValueAtTime(760, StartTime);
        PrimaryTone.frequency.exponentialRampToValueAtTime(420, EndTime);

        AccentTone.type = "sine";
        AccentTone.frequency.setValueAtTime(1180, StartTime);
        AccentTone.frequency.exponentialRampToValueAtTime(720, StartTime + 0.038);

        const Peak = Math.max(0.0001, 0.48 * SoundVolume);
        MasterGain.gain.setValueAtTime(0.0001, StartTime);
        MasterGain.gain.exponentialRampToValueAtTime(Peak, StartTime + 0.002);
        MasterGain.gain.exponentialRampToValueAtTime(Math.max(0.0001, Peak * 0.34), StartTime + 0.022);
        MasterGain.gain.exponentialRampToValueAtTime(0.0001, EndTime);

        PrimaryTone.connect(MasterGain);
        AccentTone.connect(MasterGain);
        MasterGain.connect(Context.destination);

        PrimaryTone.start(StartTime);
        AccentTone.start(StartTime);
        AccentTone.stop(StartTime + 0.042);
        PrimaryTone.stop(EndTime);
        return true;
    }

    function DrawClick(Context) {
        if (!Context || Context.state !== "running" || SoundVolume <= 0) return false;

        const Buffer = GetClickAudioBuffer(Context);
        if (!Buffer) return DrawClickOscillators(Context);

        try {
            const StartTime = Context.currentTime;
            const Source = Context.createBufferSource();
            const MasterGain = Context.createGain();
            Source.buffer = Buffer;
            MasterGain.gain.setValueAtTime(SoundVolume, StartTime);
            Source.connect(MasterGain);
            MasterGain.connect(Context.destination);
            Source.addEventListener("ended", () => {
                try { Source.disconnect(); } catch {}
                try { MasterGain.disconnect(); } catch {}
            }, { once: true });
            Source.start(StartTime);
            return true;
        } catch {
            return DrawClickOscillators(Context);
        }
    }

    function DrawBell(Context) {
        if (!Context || Context.state !== "running" || SoundVolume <= 0) return false;

        const StartTime = Context.currentTime;
        const MasterGain = Context.createGain();
        MasterGain.gain.setValueAtTime(0.76, StartTime);
        MasterGain.connect(Context.destination);

        const Partials = [
            { frequency: 880, gain: 0.76 },
            { frequency: 1320, gain: 0.36 },
            { frequency: 1760, gain: 0.2 }
        ];

        for (const Partial of Partials) {
            const Oscillator = Context.createOscillator();
            const PartialGain = Context.createGain();

            Oscillator.type = "sine";
            Oscillator.frequency.setValueAtTime(Partial.frequency, StartTime);
            Oscillator.frequency.exponentialRampToValueAtTime(Partial.frequency * 0.94, StartTime + 0.75);

            const Peak = Math.max(0.0001, Math.min(0.95, Partial.gain * SoundVolume));
            PartialGain.gain.setValueAtTime(0.0001, StartTime);
            PartialGain.gain.exponentialRampToValueAtTime(Peak, StartTime + 0.008);
            PartialGain.gain.exponentialRampToValueAtTime(Math.max(0.0001, Peak * 0.45), StartTime + 0.18);
            PartialGain.gain.exponentialRampToValueAtTime(0.0001, StartTime + 1.05);

            Oscillator.connect(PartialGain);
            PartialGain.connect(MasterGain);
            Oscillator.start(StartTime);
            Oscillator.stop(StartTime + 1.08);
        }

        return true;
    }

    function PlayClick() {
        if (SoundsPaused || !SoundSettingsReady || SoundVolume <= 0) return Promise.resolve(false);

        return ResumeAudio().then(Context => DrawClick(Context));
    }

    function ClickableTarget(Target) {
        const Clickable = Target?.closest?.(
            "button,[role='button'],a[href],input[type='button'],input[type='submit'],summary,[data-story-go],[data-story-back]"
        );

        if (!Clickable || Clickable.disabled || Clickable.getAttribute("aria-disabled") === "true") {
            return null;
        }

        if (Clickable.closest("#ChatForm, #GameChatForm")) return null;

        return Clickable;
    }

    function PlayClickFromStandalonePage(Event) {
        const Clickable = ClickableTarget(Event.target);
        if (!Clickable || !Event.isTrusted) return;
        AudioUnlocked = true;
        PlayClick();
    }

    // The persistent shell owns click playback for managed iframe pages.
    // Standalone pages keep this local fallback.
    let IsManagedByStoryShell = false;
    try {
        IsManagedByStoryShell = Boolean(
            window.parent !== window && window.parent.StoryShell?.IsPersistentShell
        );
    } catch {}
    if (!IsManagedByStoryShell) {
        document.addEventListener("click", PlayClickFromStandalonePage, { capture: true });
    }

    function Configure(Settings = {}) {
        const NextSoundVolume = Number(Settings.soundVolume);
        if (!Number.isFinite(NextSoundVolume)) return;
        SoundVolume = Clamp(NextSoundVolume, SoundVolume);
        SoundSettingsReady = true;
    }

    function UnlockAudio() {
        AudioUnlocked = true;
        return ResumeAudio();
    }


    let NotificationAudio = null;
    let NotificationPlaying = false;

    function GetNotificationAudio() {
        if (NotificationAudio) return NotificationAudio;
        try {
            NotificationAudio = new Audio(new URL("sounds/ui/discord-notification.mp3", document.baseURI).href);
            NotificationAudio.preload = "auto";
            NotificationAudio.addEventListener("ended", () => {
                NotificationPlaying = false;
            });
            NotificationAudio.addEventListener("error", () => {
                NotificationPlaying = false;
            });
        } catch {
            NotificationAudio = null;
        }
        return NotificationAudio;
    }

    function PlayNotificationSound() {
        if (SoundsPaused || !SoundSettingsReady || SoundVolume <= 0 || NotificationPlaying) {
            return Promise.resolve(false);
        }

        const AudioElement = GetNotificationAudio();
        if (!AudioElement) return Promise.resolve(false);

        NotificationPlaying = true;
        AudioElement.volume = Math.max(0, Math.min(1, SoundVolume));

        try {
            const PlayPromise = AudioElement.play();
            if (!PlayPromise?.then) return Promise.resolve(true);
            return PlayPromise.catch(() => {
                NotificationPlaying = false;
                return false;
            });
        } catch {
            NotificationPlaying = false;
            return Promise.resolve(false);
        }
    }

    const MessageNotificationQueueLimit = 12;
    let MessageNotificationQueue = [];
    let MessageNotificationActive = false;
    let MessageNotificationDrainTimer = null;
    const RecentMessageNotificationIds = new Set();

    function QueueMessageNotification(Options = {}) {
        if (SoundsPaused || !SoundSettingsReady || SoundVolume <= 0) return false;
        const Sender = String(Options?.username || "").trim().toLowerCase();
        const Account = String(Options?.accountUsername || "").trim().toLowerCase();
        if (!Sender || !Account || Sender === Account) return false;

        const MessageId = String(
            Options?.messageId || [
                Sender,
                Options?.sentAt || "",
                String(Options?.text || "").slice(0, 80)
            ].join("|")
        ).trim().slice(0, 240);
        if (MessageId && RecentMessageNotificationIds.has(MessageId)) return false;
        if (MessageNotificationQueue.length >= MessageNotificationQueueLimit) return false;

        if (MessageId) {
            RecentMessageNotificationIds.add(MessageId);
            if (RecentMessageNotificationIds.size > 256) {
                const Oldest = RecentMessageNotificationIds.values().next().value;
                RecentMessageNotificationIds.delete(Oldest);
            }
        }

        MessageNotificationQueue.push(true);
        DrainMessageNotificationQueue();
        return true;
    }

    function DrainMessageNotificationQueue() {
        if (MessageNotificationActive || MessageNotificationDrainTimer !== null) return;
        if (SoundsPaused || !SoundSettingsReady || SoundVolume <= 0) {
            MessageNotificationQueue = [];
            return;
        }
        if (!MessageNotificationQueue.length) return;
        if (NotificationPlaying) {
            MessageNotificationDrainTimer = window.setTimeout(() => {
                MessageNotificationDrainTimer = null;
                DrainMessageNotificationQueue();
            }, 80);
            return;
        }

        const AudioElement = GetNotificationAudio();
        if (!AudioElement) {
            MessageNotificationQueue = [];
            return;
        }

        MessageNotificationQueue.shift();
        MessageNotificationActive = true;
        NotificationPlaying = true;
        AudioElement.volume = Math.max(0, Math.min(1, SoundVolume));
        try { AudioElement.currentTime = 0; } catch {}

        let Finished = false;
        const Finish = () => {
            if (Finished) return;
            Finished = true;
            MessageNotificationActive = false;
            NotificationPlaying = false;
            MessageNotificationDrainTimer = window.setTimeout(() => {
                MessageNotificationDrainTimer = null;
                DrainMessageNotificationQueue();
            }, 120);
        };

        AudioElement.addEventListener("ended", Finish, { once: true });
        AudioElement.addEventListener("error", Finish, { once: true });
        try {
            const PlayPromise = AudioElement.play();
            if (PlayPromise?.catch) PlayPromise.catch(Finish);
            else if (!PlayPromise) Finish();
        } catch {
            Finish();
        }
    }

    function PlaySound(Name = "click", Options = {}) {
        if (SoundsPaused || !SoundSettingsReady || SoundVolume <= 0) return Promise.resolve(false);

        if (String(Name) === "timerBell") {
            return ResumeAudio().then(Context => DrawBell(Context));
        }

        if (String(Name) === "message") {
            const Sender = String(Options?.username ?? "").trim().toLowerCase();
            const CurrentAccount = String(Options?.accountUsername ?? "").trim().toLowerCase();
            if (Sender && CurrentAccount && Sender === CurrentAccount) return Promise.resolve(false);
            return PlayNotificationSound();
        }

        return PlayClick();
    }

    function PauseSounds() {
        SoundsPaused = true;
        MessageNotificationQueue = [];
        if (MessageNotificationDrainTimer !== null) {
            window.clearTimeout(MessageNotificationDrainTimer);
            MessageNotificationDrainTimer = null;
        }

        if (AudioContextInstance?.state === "running") {
            try {
                const PausePromise = AudioContextInstance.suspend();
                if (PausePromise?.catch) PausePromise.catch(() => {});
            } catch {}
        }
    }

    function ResumeSounds() {
        SoundsPaused = false;
        return ResumeAudio();
    }

    function ShutdownLegacyAudio() {
        AudioUnlocked = false;

        if (AudioContextInstance?.state === "running") {
            try {
                const SuspendPromise = AudioContextInstance.suspend();
                if (SuspendPromise?.catch) SuspendPromise.catch(() => {});
            } catch {}
        }
    }

    function GetSoundState() {
        return {
            audioUnlocked: AudioUnlocked,
            settingsReady: SoundSettingsReady,
            contextState: AudioContextInstance?.state || "closed",
            soundVolume: SoundVolume,
            clickBufferCached: Boolean(ClickAudioBuffer)
        };
    }

    PlaySound.V11Wrapped = true;

    return {
        Configure,
        PlayMusic() {},
        PlaySound,
        QueueMessageNotification,
        StopMusic() {},
        UnlockAudio,
        ShutdownLegacyAudio,
        PauseSounds,
        ResumeSounds,
        GetSoundState,
        PlayNotificationSound
    };
})();
