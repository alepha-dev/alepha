import { $hook, $inject, Alepha } from "alepha";
import { DateTimeProvider, type Timeout } from "alepha/datetime";

/**
 * Per-call overrides of {@link NotificationChime.play}.
 */
export interface NotificationChimePlayOptions {
  /**
   * Identifies the event (a message id): a key already played or claimed by
   * any tab within {@link NotificationChimeOptions.dedupeTtlMs} never plays
   * again.
   */
  dedupeKey?: string;
  /**
   * Loudness, from `0` to `1`.
   */
  volume?: number;
  /**
   * Minimum interval since the last chime of any tab, in milliseconds.
   */
  cooldownMs?: number;
  /**
   * An audio file to play instead of the synthesized chime.
   */
  url?: string;
}

/**
 * The chime's defaults, set with {@link NotificationChime.configure}.
 */
export interface NotificationChimeOptions {
  /**
   * @default 0.4
   */
  volume: number;
  /**
   * Minimum interval between two chimes, across tabs, so a burst of
   * messages chimes once.
   *
   * @default 2500
   */
  cooldownMs: number;
  /**
   * How long a played or claimed `dedupeKey` is remembered.
   *
   * @default 60000
   */
  dedupeTtlMs: number;
  /**
   * How many keys are remembered at most, the oldest dropped first.
   *
   * @default 200
   */
  maxDedupeKeys: number;
  /**
   * The `BroadcastChannel` name, and the `localStorage` key prefix, the
   * tabs of one origin coordinate on.
   *
   * @default "alepha:notification-chime"
   */
  channelName: string;
  /**
   * An audio file to play instead of the synthesized two-tone chime.
   */
  url?: string;
}

/**
 * What a tab tells its siblings when it claims a chime.
 */
export interface NotificationChimeClaim {
  key?: string;
  at: number;
  /**
   * The event was handled without a sound ({@link NotificationChime.dismiss}):
   * its key is taken, and the cooldown does not start.
   */
  silent?: boolean;
}

/**
 * A subtle notification sound, played once across every open tab of the
 * origin.
 *
 * - **Autoplay**: a browser refuses sound before the reader has interacted
 *   with the page. The first `pointerdown` or `keydown` unlocks it (or an
 *   explicit {@link unlock} from a control, such as a sound toggle); until
 *   then {@link play} does nothing, silently.
 * - **Bursts**: a chime within `cooldownMs` (2.5 s) of the previous one, in
 *   any tab, is skipped.
 * - **Tabs**: every tab receives the same live frame. The focused tab
 *   claims and plays at once; every other one (hidden, or visible in a
 *   window beside it) waits 50 to 150 ms, so the first claim, broadcast over
 *   `BroadcastChannel` (and `localStorage` where there is none), silences the
 *   others. A `dedupeKey` (a message id) is remembered
 *   for a minute, so the same event never chimes twice.
 *
 * The default sound is synthesized with the Web Audio API: no asset, no
 * request. `url` plays a file instead.
 *
 * `@alepha/ui` has no module: register it before the container starts,
 * `alepha.with(NotificationChime)`, and read it from components with
 * `useNotificationChime()`.
 */
export class NotificationChime {
  protected readonly alepha = $inject(Alepha);
  protected readonly dateTime = $inject(DateTimeProvider);

  protected options: NotificationChimeOptions = {
    volume: 0.4,
    cooldownMs: 2500,
    dedupeTtlMs: 60_000,
    maxDedupeKeys: 200,
    channelName: "alepha:notification-chime",
  };

  /**
   * True once a gesture (or {@link unlock}) allowed sound.
   */
  protected unlocked = false;

  protected audioContext?: AudioContext;

  /**
   * When the last chime of any tab was claimed, by this tab's clock.
   */
  protected lastChimeAt?: number;

  /**
   * Played or claimed keys and when, oldest first.
   */
  protected readonly seen = new Map<string, number>();

  protected channel?: BroadcastChannel;

  /**
   * Waits of tabs without the focus still running, each with the resolver of its `play`.
   */
  protected readonly pending = new Map<Timeout, () => void>();

  protected listening = false;

  protected readonly onGesture = () => {
    this.unlock();
  };

  protected readonly onStorage = (event: StorageEvent) => {
    if (event.key !== this.storageKey) {
      return;
    }
    const claim = this.parseClaim(event.newValue);
    if (claim) {
      this.receiveClaim(claim);
    }
  };

  protected readonly onStart = $hook({
    on: "start",
    handler: () => {
      if (!this.alepha.isBrowser()) {
        return;
      }
      this.listen();
    },
  });

  protected readonly onStop = $hook({
    on: "stop",
    handler: () => {
      this.dispose();
    },
  });

  /**
   * Change the defaults.
   */
  public configure(options: Partial<NotificationChimeOptions>): this {
    const channelName = this.options.channelName;
    this.options = { ...this.options, ...options };
    if (this.listening && channelName !== this.options.channelName) {
      this.closeChannel();
      this.openChannel();
    }
    return this;
  }

  /**
   * Allow sound from now on. Called on the first gesture; call it from a
   * control too (a sound toggle being switched on is a gesture).
   */
  public unlock(): void {
    if (!this.alepha.isBrowser()) {
      return;
    }
    this.unlocked = true;
    this.removeGestureListeners();
    if (this.options.url) {
      return;
    }
    try {
      this.audioContext ??= this.createAudioContext();
      if (this.audioContext?.state === "suspended") {
        this.audioContext.resume().catch(() => undefined);
      }
    } catch {
      // No Web Audio: the chime stays silent.
    }
  }

  /**
   * True when a gesture or {@link unlock} allowed sound.
   */
  public isUnlocked(): boolean {
    return this.unlocked;
  }

  /**
   * Chime, unless another tab already did for this event, a chime played
   * within the cooldown, or sound is not unlocked yet. Resolves `true` when
   * this tab played it. Never rejects.
   */
  public async play(
    options: NotificationChimePlayOptions = {},
  ): Promise<boolean> {
    if (!this.alepha.isBrowser() || !this.unlocked) {
      return false;
    }
    if (!this.mayClaim(options)) {
      return false;
    }

    if (!this.isFocused()) {
      // Every tab got the same frame within a millisecond: a tab without the
      // focus gives the focused sibling (or the fastest waiting one) time to
      // claim. Two windows side by side are both visible, and only one of
      // them has the focus.
      await this.waitForSiblings();
      if (!this.unlocked || !this.mayClaim(options)) {
        return false;
      }
    }

    this.claim(options.dedupeKey);
    this.sound(options);
    return true;
  }

  /**
   * Take an event without a sound: a tab that already shows what the event
   * is about (the conversation a message lands in) handles it, and its
   * hidden siblings must not chime for it. The key is broadcast like a
   * played one; the cooldown does not start, so another event still chimes.
   */
  public dismiss(dedupeKey: string): void {
    if (!this.alepha.isBrowser()) {
      return;
    }
    this.claim(dedupeKey, true);
  }

  /**
   * Stop listening and release the audio context. A chime waiting for its
   * siblings resolves `false`.
   */
  public dispose(): void {
    for (const [timeout, resolve] of this.pending) {
      this.dateTime.clearTimeout(timeout);
      resolve();
    }
    this.pending.clear();
    this.removeGestureListeners();
    this.closeChannel();
    if (this.listening && typeof window !== "undefined") {
      window.removeEventListener("storage", this.onStorage);
    }
    this.listening = false;
    this.unlocked = false;
    this.audioContext?.close?.().catch(() => undefined);
    this.audioContext = undefined;
    this.seen.clear();
    this.lastChimeAt = undefined;
  }

  // -------------------------------------------------------------------------------------------------------------------

  protected get storageKey(): string {
    return `${this.options.channelName}:claim`;
  }

  protected listen(): void {
    if (this.listening) {
      return;
    }
    this.listening = true;
    const capture = { capture: true, passive: true };
    window.addEventListener("pointerdown", this.onGesture, capture);
    window.addEventListener("keydown", this.onGesture, capture);
    window.addEventListener("storage", this.onStorage);
    this.openChannel();
  }

  protected removeGestureListeners(): void {
    if (typeof window === "undefined") {
      return;
    }
    window.removeEventListener("pointerdown", this.onGesture, true);
    window.removeEventListener("keydown", this.onGesture, true);
  }

  protected openChannel(): void {
    if (typeof BroadcastChannel === "undefined") {
      return;
    }
    try {
      this.channel = new BroadcastChannel(this.options.channelName);
      this.channel.onmessage = (event: MessageEvent) => {
        const claim = event.data as NotificationChimeClaim | undefined;
        if (claim && typeof claim.at === "number") {
          this.receiveClaim(claim);
        }
      };
    } catch {
      this.channel = undefined;
    }
  }

  protected closeChannel(): void {
    this.channel?.close();
    this.channel = undefined;
  }

  protected isHidden(): boolean {
    return typeof document !== "undefined" && document.hidden === true;
  }

  protected hasFocus(): boolean {
    return (
      typeof document === "undefined" ||
      typeof document.hasFocus !== "function" ||
      document.hasFocus()
    );
  }

  /**
   * The tab that plays without waiting: visible, and holding the focus.
   */
  protected isFocused(): boolean {
    return !this.isHidden() && this.hasFocus();
  }

  /**
   * The wait of a tab without the focus, 50 to 150 ms.
   */
  protected coordinationDelay(): number {
    return 50 + Math.floor(Math.random() * 100);
  }

  protected waitForSiblings(): Promise<void> {
    return new Promise((resolve) => {
      const timeout = this.dateTime.createTimeout(() => {
        this.pending.delete(timeout);
        resolve();
      }, this.coordinationDelay());
      this.pending.set(timeout, resolve);
    });
  }

  /**
   * Neither the key nor the cooldown stands in the way, here or in the
   * latest claim another tab stored.
   */
  protected mayClaim(options: NotificationChimePlayOptions): boolean {
    const now = this.dateTime.nowMillis();
    const stored = this.readStoredClaim();
    if (stored) {
      if (stored.key) {
        this.remember(stored.key, stored.at);
      }
      if (
        !stored.silent &&
        (this.lastChimeAt === undefined || stored.at > this.lastChimeAt)
      ) {
        this.lastChimeAt = stored.at;
      }
    }

    const key = options.dedupeKey;
    if (key && this.isSeen(key, now)) {
      return false;
    }
    const cooldown = options.cooldownMs ?? this.options.cooldownMs;
    return this.lastChimeAt === undefined || now - this.lastChimeAt >= cooldown;
  }

  protected claim(key: string | undefined, silent = false): void {
    const at = this.dateTime.nowMillis();
    if (!silent) {
      this.lastChimeAt = at;
    }
    if (key) {
      this.remember(key, at);
    }
    const claim: NotificationChimeClaim = silent
      ? { key, at, silent: true }
      : { key, at };
    try {
      this.channel?.postMessage(claim);
    } catch {
      // A closed channel: localStorage still carries it.
    }
    try {
      window.localStorage?.setItem(this.storageKey, JSON.stringify(claim));
    } catch {
      // Storage disabled or full: the channel carried it.
    }
  }

  protected receiveClaim(claim: NotificationChimeClaim): void {
    // By this tab's clock: the claim was made just now.
    const now = this.dateTime.nowMillis();
    if (!claim.silent) {
      this.lastChimeAt = now;
    }
    if (claim.key) {
      this.remember(claim.key, now);
    }
  }

  protected readStoredClaim(): NotificationChimeClaim | undefined {
    try {
      return this.parseClaim(window.localStorage?.getItem(this.storageKey));
    } catch {
      return undefined;
    }
  }

  protected parseClaim(
    value: string | null | undefined,
  ): NotificationChimeClaim | undefined {
    if (!value) {
      return undefined;
    }
    try {
      const claim = JSON.parse(value) as NotificationChimeClaim;
      return typeof claim?.at === "number" ? claim : undefined;
    } catch {
      return undefined;
    }
  }

  protected remember(key: string, at: number): void {
    const previous = this.seen.get(key);
    if (previous !== undefined && previous >= at) {
      return;
    }
    this.seen.delete(key);
    this.seen.set(key, at);
    while (this.seen.size > this.options.maxDedupeKeys) {
      const oldest = this.seen.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.seen.delete(oldest);
    }
  }

  protected isSeen(key: string, now: number): boolean {
    const at = this.seen.get(key);
    if (at === undefined) {
      return false;
    }
    if (now - at >= this.options.dedupeTtlMs) {
      this.seen.delete(key);
      return false;
    }
    return true;
  }

  /**
   * Play the sound. Any failure is silent.
   */
  protected sound(options: NotificationChimePlayOptions): void {
    const volume = Math.min(
      1,
      Math.max(0, options.volume ?? this.options.volume),
    );
    const url = options.url ?? this.options.url;
    try {
      if (url) {
        const audio = this.createAudio(url);
        audio.volume = volume;
        audio.play()?.catch?.(() => undefined);
        return;
      }
      this.audioContext ??= this.createAudioContext();
      const context = this.audioContext;
      if (!context) {
        return;
      }
      if (context.state === "suspended") {
        context.resume().catch(() => undefined);
      }
      this.synthesize(context, volume);
    } catch {
      // Autoplay refused, no audio device, no Web Audio: stay silent.
    }
  }

  /**
   * Two soft sine tones, a fifth apart.
   */
  protected synthesize(context: AudioContext, volume: number): void {
    const start = context.currentTime;
    const tones: Array<[number, number]> = [
      [880, 0],
      [1318.5, 0.12],
    ];
    for (const [frequency, offset] of tones) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(frequency, start + offset);
      gain.gain.setValueAtTime(0.0001, start + offset);
      gain.gain.exponentialRampToValueAtTime(
        Math.max(0.0001, volume * 0.5),
        start + offset + 0.02,
      );
      gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + 0.35);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(start + offset);
      oscillator.stop(start + offset + 0.4);
    }
  }

  protected createAudioContext(): AudioContext | undefined {
    const AudioContextClass =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    return AudioContextClass ? new AudioContextClass() : undefined;
  }

  protected createAudio(url: string): HTMLAudioElement {
    return new Audio(url);
  }
}
