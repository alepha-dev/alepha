import { BadRequestError } from "alepha/server";
import { beforeEach, describe, it } from "vitest";

import type { UserPreferenceChange } from "../../../../api/schemas/userPreferenceChangeSchema.ts";
import { UserPreferenceOutbox } from "./UserPreferenceOutbox.ts";

/**
 * The changes of a preference the server does not hold yet (#Q6381).
 */
describe("UserPreferenceOutbox", () => {
  let sent: UserPreferenceChange[];
  let failure: Error | undefined;

  beforeEach(() => {
    window.localStorage.clear();
    sent = [];
    failure = undefined;
  });

  const save = async (change: UserPreferenceChange) => {
    sent.push(change);
    if (failure) throw failure;
  };

  const kept = (key: string) =>
    UserPreferenceOutbox.readUnsaved(key).map((copy) => copy.change);

  it("sends a burst as one change, and keeps a copy until it is saved", async ({
    expect,
  }) => {
    const outbox = UserPreferenceOutbox.of("burst", save);
    outbox.record({ set: { size: 20 } });
    outbox.record({ set: { size: 50 } });
    outbox.record({ unset: ["sort"] });

    const change = { set: { size: 50 }, unset: ["sort"] };
    expect(kept("burst")).toEqual([change]);
    expect(await outbox.flush()).toBe(true);
    expect(sent).toEqual([change]);
    expect(kept("burst")).toEqual([]);
  });

  it("sends a change that failed again with the next one, the newer winning", async ({
    expect,
  }) => {
    const outbox = UserPreferenceOutbox.of("failed", save);
    failure = new TypeError("offline");
    outbox.record({ set: { size: 20, sort: "a" } });
    expect(await outbox.flush()).toBe(false);
    expect(kept("failed")).toEqual([
      {
        set: { size: 20, sort: "a" },
      },
    ]);

    failure = undefined;
    outbox.record({ set: { sort: "b" } });
    expect(await outbox.flush()).toBe(true);
    expect(sent.at(-1)).toEqual({ set: { size: 20, sort: "b" } });
    expect(kept("failed")).toEqual([]);
  });

  it("drops a change the server refuses, so the next one goes through", async ({
    expect,
  }) => {
    const outbox = UserPreferenceOutbox.of("refused", save);
    failure = new BadRequestError("too large");
    outbox.record({ set: { blob: "x" } });
    expect(await outbox.flush()).toBe(false);
    expect(kept("refused")).toEqual([]);

    failure = undefined;
    outbox.record({ set: { size: 50 } });
    expect(await outbox.flush()).toBe(true);
    expect(sent.at(-1)).toEqual({ set: { size: 50 } });
  });

  it("sends one request at a time, and is taken over while it has one", async ({
    expect,
  }) => {
    let answer = () => {};
    const outbox = UserPreferenceOutbox.of("slow", async (change) => {
      sent.push(change);
      if (sent.length === 1) {
        await new Promise<void>((resolve) => {
          answer = resolve;
        });
      }
    });
    outbox.record({ set: { size: 20 } });
    const first = outbox.flush();
    expect(UserPreferenceOutbox.of("slow", save)).toBe(outbox);

    outbox.record({ set: { sort: "a" } });
    const second = outbox.flush();
    expect(sent).toHaveLength(1);
    expect(kept("slow")).toEqual([
      {
        set: { size: 20, sort: "a" },
      },
    ]);

    const quiet = UserPreferenceOutbox.settled("slow").then(
      () => sent.length === 2,
    );
    answer();
    expect(await Promise.all([first, second])).toEqual([true, true]);
    // A read of the key waits for the save queued behind the first, too.
    expect(await quiet).toBe(true);
    expect(sent).toEqual([{ set: { size: 20 } }, { set: { sort: "a" } }]);
    expect(UserPreferenceOutbox.of("slow", save)).not.toBe(outbox);
  });

  it("keeps the rest of a change whose named entries the server refuses", async ({
    expect,
  }) => {
    const outbox = UserPreferenceOutbox.of("too-many", async (change) => {
      sent.push(change);
      if (change.entries) throw new BadRequestError("too large");
    });
    outbox.record({
      set: { sort: "a" },
      entries: { savedFilters: { set: [{ name: "Mine" }] } },
    });
    expect(await outbox.flush()).toBe(false);
    expect(await outbox.flush()).toBe(true);
    expect(sent.at(-1)).toEqual({ set: { sort: "a" } });
    expect(kept("too-many")).toEqual([]);
  });

  it("leaves what another tab has not saved, and takes it over on a mount", async ({
    expect,
  }) => {
    const mine = { entries: { savedFilters: { set: [{ name: "Mine" }] } } };
    window.localStorage.setItem(
      "shared.unsavedChange.closed-tab",
      JSON.stringify(mine),
    );
    const outbox = UserPreferenceOutbox.of("shared", save);
    outbox.record({ set: { sort: "b" } });
    await outbox.flush();
    expect(kept("shared")).toEqual([mine]);

    const next = UserPreferenceOutbox.of("shared", save);
    next.adopt(mine, UserPreferenceOutbox.readUnsaved("shared"));
    expect(kept("shared")).toEqual([mine]);
    await next.flush();
    expect(sent.at(-1)).toEqual(mine);
    expect(kept("shared")).toEqual([]);
  });
});
