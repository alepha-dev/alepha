import { BadgeProvider, MemoryBadgeProvider } from "@alepha/capacitor";
import { inboxUnreadAtom } from "@alepha/ui/shell";
import { Alepha } from "alepha";
import { currentUserAtom } from "alepha/security";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NativeBadge } from "./NativeBadge.ts";

describe("NativeBadge", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const create = async () => {
    const app = Alepha.create({ env: { LOG_LEVEL: "silent" } }).with({
      provide: BadgeProvider,
      use: MemoryBadgeProvider,
    });
    app.inject(NativeBadge);
    alepha = app;
    await app.start();
    app.store.set(currentUserAtom, { id: "ada", roles: [] });
    return {
      app,
      badge: app.inject(MemoryBadgeProvider),
      read: (count: number) => app.store.set(inboxUnreadAtom, { count }),
    };
  };

  it("follows the bell's count, down to nothing", async () => {
    const { badge, read } = await create();
    read(3);
    await vi.waitFor(() => expect(badge.count).toBe(3));
    read(0);
    await vi.waitFor(() => expect(badge.count).toBe(0));
  });

  it("puts the count back over a push's when the app is on screen or returns", async () => {
    const { app, badge, read } = await create();
    read(1);
    await vi.waitFor(() => expect(badge.count).toBe(1));

    badge.count = 9;
    await app.events.emit("capacitor:app:stateChanged", { active: false });
    expect(badge.count).toBe(9);
    await app.events.emit("capacitor:app:stateChanged", { active: true });
    expect(badge.count).toBe(1);

    badge.count = 9;
    await app.events.emit("capacitor:push:received", {
      notification: { data: {} },
    });
    expect(badge.count).toBe(1);
  });

  it("keeps the last push's number until a count is read, and clears it on sign-out", async () => {
    const { app, badge } = await create();
    badge.count = 4;
    await app.events.emit("capacitor:app:stateChanged", { active: true });
    expect(badge.count).toBe(4);

    await app.events.emit("react:auth:logout:before", {});
    expect(badge.count).toBe(0);
  });
});
