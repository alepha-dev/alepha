import { Capacitor } from "@capacitor/core";
import { Alepha } from "alepha";
import { afterEach, describe, expect, it } from "vitest";

import { BadgeProvider, NativeBadgeProvider } from "../index.ts";

/**
 * The iOS plugin, recorded.
 */
class RecordedBadgeProvider extends NativeBadgeProvider {
  public display = "granted";
  public counts: number[] = [];

  protected override getPlugin() {
    return {
      checkPermissions: async () => ({ display: this.display }),
      set: async ({ count }: { count: number }) => void this.counts.push(count),
    };
  }
}

/**
 * What Capacitor reads to know its shell: the platform's bridge, and the
 * plugins compiled in.
 */
const shell = (platform?: "ios" | "android", plugins: string[] = []) => {
  const target = window as any;
  target.webkit =
    platform === "ios" ? { messageHandlers: { bridge: {} } } : undefined;
  target.androidBridge = platform === "android" ? {} : undefined;
  (Capacitor as any).PluginHeaders = plugins.map((name) => ({
    name,
    methods: [],
  }));
};

describe("BadgeProvider", () => {
  afterEach(() => shell());

  it("does nothing in a browser", async () => {
    const alepha = Alepha.create();
    const badge = alepha.inject(BadgeProvider);
    expect(badge.isAvailable()).toBe(false);
    await badge.set(3);
    expect(alepha.inject(NativeBadgeProvider).isAvailable()).toBe(false);
  });

  it("puts the number on the icon, and takes it away", async () => {
    const badge = Alepha.create().inject(RecordedBadgeProvider);
    shell("ios", ["Badge"]);
    expect(badge.isAvailable()).toBe(true);
    await badge.set(3);
    await badge.set(0);
    expect(badge.counts).toEqual([3, 0]);
  });

  it("never sets off the system's question, and still clears without permission", async () => {
    const badge = Alepha.create().inject(RecordedBadgeProvider);
    shell("ios", ["Badge"]);
    badge.display = "prompt";
    await badge.set(3);
    await badge.set(0);
    expect(badge.counts).toEqual([0]);
  });

  it("is unavailable on Android and without the plugin", async () => {
    const badge = Alepha.create().inject(RecordedBadgeProvider);
    shell("android", ["Badge"]);
    expect(badge.isAvailable()).toBe(false);
    await badge.set(3);
    shell("ios");
    expect(badge.isAvailable()).toBe(false);
    await badge.set(3);
    expect(badge.counts).toEqual([]);
  });
});
