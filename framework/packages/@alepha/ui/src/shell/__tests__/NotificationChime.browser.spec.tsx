import { render } from "@testing-library/react";
import { Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaContext } from "alepha/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  NotificationChime,
  type NotificationChimePlayOptions,
} from "../NotificationChime.ts";
import {
  type NotificationChimeHandle,
  useNotificationChime,
} from "../useNotificationChime.ts";

/**
 * jsdom has no Web Audio and no media playback: the chime is a subclass
 * that records what it would have played. Two containers share one jsdom
 * window, so "another tab" is a second container, hidden (or without the
 * focus) by its own flag.
 */
class TestChime extends NotificationChime {
  public played: Array<{ volume: number; url?: string }> = [];
  public hidden = false;
  public focused = true;
  public delay = 100;
  public audioFails = false;
  public useStorage = true;
  public useChannel = true;
  public contexts = 0;

  protected override isHidden(): boolean {
    return this.hidden;
  }

  protected override hasFocus(): boolean {
    return this.focused;
  }

  protected override coordinationDelay(): number {
    return this.delay;
  }

  protected override createAudioContext(): AudioContext | undefined {
    this.contexts++;
    return {
      state: "suspended",
      resume: async () => undefined,
      close: async () => undefined,
    } as unknown as AudioContext;
  }

  protected override synthesize(_: AudioContext, volume: number): void {
    this.played.push({ volume });
  }

  protected override createAudio(url: string): HTMLAudioElement {
    const played = this.played;
    const fails = this.audioFails;
    const audio = {
      volume: 1,
      play: () => {
        if (fails) {
          return Promise.reject(new Error("NotAllowedError"));
        }
        played.push({ volume: audio.volume, url });
        return Promise.resolve();
      },
    };
    return audio as unknown as HTMLAudioElement;
  }

  protected override readStoredClaim() {
    return this.useStorage ? super.readStoredClaim() : undefined;
  }

  protected override openChannel(): void {
    if (this.useChannel) {
      super.openChannel();
    }
  }
}

describe("NotificationChime", () => {
  const apps: Alepha[] = [];

  const tab = async (configure?: (chime: TestChime) => void) => {
    const alepha = Alepha.create().with({
      provide: NotificationChime,
      use: TestChime,
    });
    apps.push(alepha);
    const chime = alepha.inject(NotificationChime) as TestChime;
    chime.configure({
      channelName: `test-chime-${expect.getState().currentTestName}`,
    });
    configure?.(chime);
    await alepha.start();
    return { alepha, chime, dateTime: alepha.inject(DateTimeProvider) };
  };

  const play = (chime: TestChime, options?: NotificationChimePlayOptions) =>
    chime.play(options);

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(async () => {
    while (apps.length) {
      await apps.pop()?.stop();
    }
  });

  describe("autoplay", () => {
    it("stays silent until a gesture unlocks it", async () => {
      const { chime } = await tab();

      expect(await play(chime)).toBe(false);
      expect(chime.played).toHaveLength(0);

      window.dispatchEvent(new Event("pointerdown"));
      expect(chime.isUnlocked()).toBe(true);
      expect(chime.contexts).toBe(1);

      expect(await play(chime)).toBe(true);
      expect(chime.played).toEqual([{ volume: 0.4 }]);
    });

    it("unlocks on a key too, and explicitly", async () => {
      const a = await tab();
      window.dispatchEvent(new Event("keydown"));
      expect(a.chime.isUnlocked()).toBe(true);

      const b = await tab((chime) => chime.dispose());
      b.chime.unlock();
      expect(b.chime.isUnlocked()).toBe(true);
    });

    it("never rejects when playback is refused", async () => {
      const { chime } = await tab((it) => {
        it.audioFails = true;
        it.configure({ url: "/chime.mp3" });
      });
      chime.unlock();

      await expect(play(chime)).resolves.toBe(true);
      expect(chime.played).toHaveLength(0);
    });

    it("plays a custom file at the asked volume", async () => {
      const { chime } = await tab((it) => it.configure({ url: "/chime.mp3" }));
      chime.unlock();

      await play(chime, { volume: 0.8 });
      await play(chime, { url: "/other.mp3", cooldownMs: 0 });

      expect(chime.played).toEqual([
        { volume: 0.8, url: "/chime.mp3" },
        { volume: 0.4, url: "/other.mp3" },
      ]);
      expect(chime.contexts).toBe(0);
    });
  });

  describe("cooldown and keys", () => {
    it("chimes once per burst", async () => {
      const { chime, dateTime } = await tab();
      dateTime.pause();
      chime.unlock();

      expect(await play(chime)).toBe(true);
      expect(await play(chime)).toBe(false);
      await dateTime.travel(2499);
      expect(await play(chime)).toBe(false);
      await dateTime.travel(1);
      expect(await play(chime)).toBe(true);
      expect(await play(chime, { cooldownMs: 0 })).toBe(true);
    });

    it("never plays a key twice within its TTL", async () => {
      const { chime, dateTime } = await tab();
      dateTime.pause();
      chime.unlock();

      expect(await play(chime, { dedupeKey: "m-1" })).toBe(true);
      await dateTime.travel(3000);
      expect(await play(chime, { dedupeKey: "m-1" })).toBe(false);
      expect(await play(chime, { dedupeKey: "m-2" })).toBe(true);
      await dateTime.travel(60_000);
      expect(await play(chime, { dedupeKey: "m-1" })).toBe(true);
    });

    it("forgets the oldest key past the cap", async () => {
      const { chime } = await tab((it) =>
        it.configure({ maxDedupeKeys: 2, cooldownMs: 0 }),
      );
      chime.unlock();

      await play(chime, { dedupeKey: "a" });
      await play(chime, { dedupeKey: "b" });
      expect(await play(chime, { dedupeKey: "a" })).toBe(false);
      await play(chime, { dedupeKey: "c" });

      expect(await play(chime, { dedupeKey: "b" })).toBe(false);
      expect(await play(chime, { dedupeKey: "a" })).toBe(true);
    });

    it("keeps only the latest claim in localStorage", async () => {
      const { chime } = await tab((it) => it.configure({ cooldownMs: 0 }));
      chime.unlock();

      await play(chime, { dedupeKey: "a" });
      await play(chime, { dedupeKey: "b" });

      const keys = Object.keys(localStorage);
      expect(keys).toHaveLength(1);
      expect(JSON.parse(localStorage.getItem(keys[0]) ?? "{}").key).toBe("b");
    });
  });

  describe("tabs", () => {
    it("lets a visible tab play and silences a hidden one over BroadcastChannel", async () => {
      const visible = await tab((it) => (it.useStorage = false));
      const hidden = await tab((it) => {
        it.useStorage = false;
        it.hidden = true;
      });
      visible.chime.unlock();
      hidden.chime.unlock();

      const [a, b] = await Promise.all([
        play(hidden.chime, { dedupeKey: "m-1" }),
        play(visible.chime, { dedupeKey: "m-1" }),
      ]);

      expect(b).toBe(true);
      expect(a).toBe(false);
      expect(hidden.chime.played).toHaveLength(0);
    });

    it("lets the focused window play and silences a visible one beside it", async () => {
      const focused = await tab((it) => (it.useStorage = false));
      const beside = await tab((it) => {
        it.useStorage = false;
        it.focused = false;
      });
      focused.chime.unlock();
      beside.chime.unlock();

      const [a, b] = await Promise.all([
        play(beside.chime, { dedupeKey: "m-1" }),
        play(focused.chime, { dedupeKey: "m-1" }),
      ]);

      expect(b).toBe(true);
      expect(a).toBe(false);
      expect(beside.chime.played).toHaveLength(0);
    });

    it("chimes once when two visible windows both lack the focus", async () => {
      const make = (delay: number) =>
        tab((it) => {
          it.useStorage = false;
          it.focused = false;
          it.delay = delay;
        });
      const first = await make(60);
      const second = await make(120);
      first.chime.unlock();
      second.chime.unlock();

      const results = await Promise.all([
        play(first.chime, { dedupeKey: "m-1" }),
        play(second.chime, { dedupeKey: "m-1" }),
      ]);

      expect(results).toEqual([true, false]);
      expect(first.chime.played.length + second.chime.played.length).toBe(1);
    });

    it("silences a sibling through the stored claim without a channel", async () => {
      const first = await tab((it) => (it.useChannel = false));
      const second = await tab((it) => {
        it.useChannel = false;
        it.hidden = true;
      });
      first.chime.unlock();
      second.chime.unlock();

      expect(await play(first.chime, { dedupeKey: "m-1" })).toBe(true);
      expect(await play(second.chime, { dedupeKey: "m-1" })).toBe(false);
      expect(await play(second.chime, { dedupeKey: "m-2" })).toBe(false);
    });

    it("hears a sibling's claim from a storage event", async () => {
      const { chime } = await tab((it) => (it.useStorage = false));
      chime.unlock();

      window.dispatchEvent(
        new StorageEvent("storage", {
          key: `test-chime-${expect.getState().currentTestName}:claim`,
          newValue: JSON.stringify({ key: "m-9", at: 1 }),
        }),
      );

      expect(await play(chime, { dedupeKey: "m-9", cooldownMs: 0 })).toBe(
        false,
      );
    });

    it("lets a tab showing the event silence its hidden siblings, without a cooldown", async () => {
      const showing = await tab((it) => (it.useStorage = false));
      const hidden = await tab((it) => {
        it.useStorage = false;
        it.hidden = true;
      });
      showing.chime.unlock();
      hidden.chime.unlock();

      const pending = play(hidden.chime, { dedupeKey: "m-1" });
      showing.chime.dismiss("m-1");

      expect(await pending).toBe(false);
      expect(showing.chime.played).toHaveLength(0);
      expect(hidden.chime.played).toHaveLength(0);
      // Another event still chimes at once: a dismissal is no chime.
      expect(await play(hidden.chime, { dedupeKey: "m-2" })).toBe(true);
    });

    it("reads a stored dismissal as a taken key, not a chime", async () => {
      const first = await tab((it) => (it.useChannel = false));
      const second = await tab((it) => (it.useChannel = false));
      second.chime.unlock();

      first.chime.dismiss("m-1");

      expect(await play(second.chime, { dedupeKey: "m-1" })).toBe(false);
      expect(await play(second.chime, { dedupeKey: "m-2" })).toBe(true);
    });

    it("a hidden tab alone still plays after its wait", async () => {
      const { chime } = await tab((it) => (it.hidden = true));
      chime.unlock();
      expect(await play(chime, { dedupeKey: "m-1" })).toBe(true);
    });
  });

  describe("lifecycle", () => {
    it("resolves a waiting chime false and stops listening on stop", async () => {
      const { alepha, chime } = await tab((it) => (it.hidden = true));
      chime.unlock();

      const pending = play(chime);
      await alepha.stop();

      expect(await pending).toBe(false);
      expect(chime.played).toHaveLength(0);
      window.dispatchEvent(new Event("pointerdown"));
      expect(chime.isUnlocked()).toBe(false);
    });

    it("does nothing outside the browser", async () => {
      const alepha = Alepha.create().with({
        provide: NotificationChime,
        use: TestChime,
      });
      Object.defineProperty(alepha, "isBrowser", { value: () => false });
      apps.push(alepha);
      const chime = alepha.inject(NotificationChime) as TestChime;
      await alepha.start();

      chime.unlock();
      expect(chime.isUnlocked()).toBe(false);
      expect(await play(chime)).toBe(false);
    });
  });

  describe("useNotificationChime", () => {
    const Probe = (props: {
      onHandle: (it: NotificationChimeHandle) => void;
    }) => {
      props.onHandle(useNotificationChime());
      return null;
    };

    it("is a no-op in a started container that did not register it", async () => {
      const alepha = Alepha.create();
      apps.push(alepha);
      await alepha.start();
      let handle: NotificationChimeHandle | undefined;

      expect(() =>
        render(
          <AlephaContext.Provider value={alepha}>
            <Probe onHandle={(it) => (handle = it)} />
          </AlephaContext.Provider>,
        ),
      ).not.toThrow();
      handle?.unlock();
      expect(await handle?.play()).toBe(false);
    });

    it("reaches the registered chime", async () => {
      const { alepha, chime } = await tab();
      let handle: NotificationChimeHandle | undefined;
      render(
        <AlephaContext.Provider value={alepha}>
          <Probe onHandle={(it) => (handle = it)} />
        </AlephaContext.Provider>,
      );

      handle?.unlock();
      expect(await handle?.play()).toBe(true);
      expect(chime.played).toHaveLength(1);
    });
  });
});
