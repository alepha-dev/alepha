import { describe, it } from "vitest";

import type { ChatMessageResource } from "../../../schemas/index.ts";
import { roomMessages } from "./useRoomMessages.ts";

const ROOM = crypto.randomUUID();
const ME = crypto.randomUUID();
const KEY = crypto.randomUUID();

const message = (
  over: Partial<ChatMessageResource> = {},
): ChatMessageResource => ({
  id: crypto.randomUUID(),
  roomId: ROOM,
  createdAt: "2026-12-17T00:00:00.000Z",
  authorId: ME,
  body: "Fast & Chat",
  mentions: [],
  references: [],
  reactions: [],
  attachments: [],
  ...over,
});

/**
 * A message just sent is one row at every step of its send (#Q5320): the
 * pending copy (#Q4112) goes in the render its stored message appears,
 * whichever of the live frame and the reply brings it first.
 */
describe("roomMessages", () => {
  const earlier = message({ id: "00000000-0000-7000-8000-000000000001" });
  const pending = message({ idempotencyKey: KEY });
  const stored = message({
    id: "00000000-0000-7000-8000-000000000002",
    idempotencyKey: KEY,
  });
  const bodies = (rows: ChatMessageResource[]) =>
    rows.filter((it) => it.body === "Fast & Chat" && it !== earlier);

  it("draws the pending copy while neither the frame nor the reply came", ({
    expect,
  }) => {
    const rows = roomMessages([{ items: [earlier] }], [pending], ROOM);
    expect(rows).toEqual([earlier, pending]);
  });

  it("frame before reply: the stored message replaces the copy at once, and stays one row once the reply adds it again", ({
    expect,
  }) => {
    // The frame wrote the stored message into the newest page; the send has
    // not settled, so the copy is still in `sending`.
    const afterFrame = roomMessages(
      [{ items: [stored, earlier] }],
      [pending],
      ROOM,
    );
    expect(afterFrame).toEqual([earlier, stored]);
    expect(bodies(afterFrame)).toHaveLength(1);

    // The reply's `add` replaces the same id where it is held.
    const afterReply = roomMessages(
      [{ items: [{ ...stored }, earlier] }],
      [pending],
      ROOM,
    );
    expect(bodies(afterReply)).toHaveLength(1);

    // Settled: the copy leaves `sending`.
    expect(roomMessages([{ items: [stored, earlier] }], [], ROOM)).toEqual([
      earlier,
      stored,
    ]);
  });

  it("reply before frame: one row once the reply adds it, and the late frame changes nothing", ({
    expect,
  }) => {
    const afterReply = roomMessages(
      [{ items: [stored, earlier] }],
      [pending],
      ROOM,
    );
    expect(afterReply).toEqual([earlier, stored]);

    const afterSettle = roomMessages([{ items: [stored, earlier] }], [], ROOM);
    const afterFrame = roomMessages(
      [{ items: [{ ...stored }, earlier] }],
      [],
      ROOM,
    );
    expect(afterSettle).toEqual([earlier, stored]);
    expect(bodies(afterFrame)).toHaveLength(1);
  });

  it("keeps a copy whose key no stored message carries, and another room's copies out", ({
    expect,
  }) => {
    const other = message({ idempotencyKey: crypto.randomUUID() });
    const elsewhere = message({
      roomId: crypto.randomUUID(),
      idempotencyKey: crypto.randomUUID(),
    });
    expect(
      roomMessages([{ items: [stored] }], [pending, other, elsewhere], ROOM),
    ).toEqual([stored, other]);
  });

  it("a stored message of another author with no key never hides a copy", ({
    expect,
  }) => {
    const theirs = message({ authorId: crypto.randomUUID() });
    expect(roomMessages([{ items: [theirs] }], [pending], ROOM)).toEqual([
      theirs,
      pending,
    ]);
  });
});
