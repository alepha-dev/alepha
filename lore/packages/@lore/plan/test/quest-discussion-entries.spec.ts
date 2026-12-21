import { describe, it } from "vitest";

import type {
  QuestCommentResource,
  QuestResource,
} from "../src/schemas/index.ts";
import { buildQuestDiscussionEntries } from "../src/web/index.ts";

/**
 * The Discussion is one feed, not two lists, so the interleaving is the
 * feature. This is the pure half of it — what belongs in the list, whose it
 * is, and in what order — kept out of the components so it can be asserted
 * without a DOM.
 */

const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";

const quest = (over: Partial<QuestResource> = {}): QuestResource =>
  ({
    id: 1,
    shortId: 1,
    title: "Probe",
    description: "",
    area: "core",
    priority: "medium",
    createdAt: "2026-08-01T10:00:00.000Z",
    createdBy: ALICE,
    updatedAt: "2026-08-01T10:00:00.000Z",
    objectives: [],
    history: [],
    attachments: [],
    tags: [],
    timerSessions: [],
    projectId: 1,
    metadata: {
      status: "todo",
      objectivesProgress: { completed: 0, total: 0 },
      totalTimeSpent: 0,
    },
    ...over,
  }) as QuestResource;

const comment = (
  id: number,
  at: string,
  authorId?: string,
): QuestCommentResource =>
  ({
    id,
    questId: 1,
    authorId,
    body: `comment ${id}`,
    createdAt: at,
    updatedAt: at,
  }) as QuestCommentResource;

describe("buildQuestDiscussionEntries", () => {
  it("carries the bot of the creation, of each event and of the completion (#Q5917)", ({
    expect,
  }) => {
    const triager = { handle: "triager", name: "Triager", sprite: "triager" };
    const worker = { handle: "worker", name: "Worker", sprite: "worker" };
    const entries = buildQuestDiscussionEntries(
      quest({
        createdByBot: triager,
        history: [
          {
            at: "2026-08-02T10:00:00.000Z",
            by: ALICE,
            action: "assigned",
            bot: worker,
          },
          { at: "2026-08-03T10:00:00.000Z", by: BOB, action: "updated" },
        ],
        completedAt: "2026-08-04T10:00:00.000Z",
        completedBy: ALICE,
        completedByBot: worker,
      }),
      [],
    );
    expect(
      entries.map((it) => it.kind === "event" && [it.action, it.bot?.name]),
    ).toEqual([
      ["created", "Triager"],
      ["assigned", "Worker"],
      ["updated", undefined],
      ["completed", "Worker"],
    ]);
  });

  it("always opens with the creation, attributed to the creator", ({
    expect,
  }) => {
    const entries = buildQuestDiscussionEntries(quest(), []);

    // The old timeline hardcoded "by You" here regardless of who created it.
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      kind: "event",
      action: "created",
      by: ALICE,
    });
  });

  it("names the feedback item a promoted quest came from", ({ expect }) => {
    const entries = buildQuestDiscussionEntries(quest({ feedbackId: 62 }), []);

    expect(entries[0]).toMatchObject({ action: "created", feedbackId: 62 });
  });

  it("interleaves comments and events by timestamp, oldest first", ({
    expect,
  }) => {
    const entries = buildQuestDiscussionEntries(
      quest({
        history: [
          { at: "2026-08-01T12:00:00.000Z", by: BOB, action: "assigned" },
        ],
        completedAt: "2026-08-01T16:00:00.000Z",
        completedBy: BOB,
      } as Partial<QuestResource>),
      [
        comment(1, "2026-08-01T11:00:00.000Z", ALICE),
        comment(2, "2026-08-01T14:00:00.000Z", BOB),
      ],
    );

    expect(entries.map((e) => e.key)).toEqual([
      "created",
      "comment-1",
      "history-0",
      "comment-2",
      "completed",
    ]);
  });

  it("derives completion from the quest's own columns, with its own actor", ({
    expect,
  }) => {
    const entries = buildQuestDiscussionEntries(
      quest({
        completedAt: "2026-08-02T09:00:00.000Z",
        completedBy: BOB,
      }),
      [],
    );

    expect(entries.at(-1)).toMatchObject({ action: "completed", by: BOB });
  });

  it("resolves a completed objective to its title", ({ expect }) => {
    const entries = buildQuestDiscussionEntries(
      quest({
        objectives: [{ id: 7, title: "Ship the rail", completed: true }],
        history: [
          {
            at: "2026-08-01T12:00:00.000Z",
            by: ALICE,
            action: "objective_completed",
            objectiveId: 7,
          },
        ],
      } as Partial<QuestResource>),
      [],
    );

    expect(entries[1]).toMatchObject({
      action: "objective_completed",
      subject: "Ship the rail",
    });
  });

  it("leaves a comment from a deleted account without an author", ({
    expect,
  }) => {
    // `authorId` is set-null rather than cascade, so the comment survives the
    // account. The feed renders a tombstone for it.
    const entries = buildQuestDiscussionEntries(quest(), [
      comment(1, "2026-08-01T11:00:00.000Z", undefined),
    ]);

    expect(entries[1]).toMatchObject({ kind: "comment", by: undefined });
  });

  it("keeps a draft and a ready as events of their own, with their actor (#E178)", ({
    expect,
  }) => {
    const entries = buildQuestDiscussionEntries(
      quest({
        history: [
          { at: "2026-08-01T11:00:00.000Z", by: ALICE, action: "drafted" },
          { at: "2026-08-01T12:00:00.000Z", by: BOB, action: "readied" },
        ],
      } as Partial<QuestResource>),
      [],
    );

    expect(entries.slice(1)).toMatchObject([
      { kind: "event", action: "drafted", by: ALICE },
      { kind: "event", action: "readied", by: BOB },
    ]);
  });

  it("reads an assign to somebody else as assigned to them, started or not, and a self-accept as taking it (#E196)", ({
    expect,
  }) => {
    const entries = buildQuestDiscussionEntries(
      quest({
        history: [
          {
            at: "2026-08-01T11:00:00.000Z",
            by: ALICE,
            action: "assigned",
            targetUserId: BOB,
            started: false,
          },
          { at: "2026-08-01T12:00:00.000Z", by: BOB, action: "assigned" },
          {
            at: "2026-08-01T13:00:00.000Z",
            by: ALICE,
            action: "assigned",
            targetUserId: ALICE,
          },
          {
            at: "2026-08-01T14:00:00.000Z",
            by: ALICE,
            action: "assigned",
            targetUserId: BOB,
          },
        ],
      } as Partial<QuestResource>),
      [],
    );

    expect(entries.slice(1)).toMatchObject([
      { action: "assigned_to", by: ALICE, target: BOB },
      { action: "assigned", by: BOB, target: undefined },
      { action: "assigned", by: ALICE, target: undefined },
      { action: "assigned_to", by: ALICE, target: BOB },
    ]);
  });
});
