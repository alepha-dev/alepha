import { formatReference } from "@lore/core/schemas";
import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";
import { BadRequestError, ConflictError } from "alepha/server";

import { type Epic, epics } from "../entities/epics.ts";
import { type Quest, quests } from "../entities/quests.ts";
import { type Release, releases } from "../entities/releases.ts";

/**
 * What a DRAFT release (`releases.draftAt`) holds and refuses (#Q6382): a
 * release planned for later, whose work nobody may start by mistake.
 *
 * - **It holds only drafts.** A quest that enters it becomes one; a quest
 *   started, completed or on hold is refused, and so are an epic that is not
 *   a draft and a quest of such an epic, whose status decides its quests'
 *   draft.
 * - **Nothing in it is marked ready or accepted** until it is open. A quest's
 *   own release wins over its epic's, as in `ReleaseGateService`.
 * - **Opening it readies nothing.** Its quests and epics stay drafts, each
 *   marked ready as usual: publishing the default could otherwise put a whole
 *   later release to do at once.
 *
 * It opens by hand, or when it becomes the default
 * (`DefaultReleaseService.set`, in that statement). Back to draft only while
 * it is not the default and holds nothing but drafts.
 */
export class ReleaseDraftService {
  protected readonly releases = $repository(releases);
  protected readonly epics = $repository(epics);
  protected readonly quests = $repository(quests);
  protected readonly dt = $inject(DateTimeProvider);

  /**
   * How many of the things in the way a refusal names.
   */
  protected static readonly NAMED = 5;

  public nameOf(release: Pick<Release, "tag" | "number">): string {
    return release.tag ?? formatReference("release", release.number);
  }

  /**
   * Why, in the words every refusal uses.
   */
  public sentence(release: Pick<Release, "tag" | "number">): string {
    return `release ${this.nameOf(release)} is a draft, open it first`;
  }

  /**
   * The release a quest is in, its own before its epic's, when that release
   * is a draft. Reads nothing for a quest in none.
   */
  public async draftReleaseOf(
    quest: Pick<Quest, "releaseId">,
    epic: Pick<Epic, "releaseId"> | undefined,
  ): Promise<Release | undefined> {
    const id = quest.releaseId ?? epic?.releaseId;
    if (id == null) return undefined;
    const release = await this.releases.findById(id);
    return release?.draftAt ? release : undefined;
  }

  /**
   * Refuse to mark a quest of a draft release ready.
   */
  public async assertQuestReadiable(
    quest: Pick<Quest, "shortId" | "releaseId">,
    epic: Pick<Epic, "releaseId"> | undefined,
  ): Promise<void> {
    const release = await this.draftReleaseOf(quest, epic);
    if (!release) return;
    throw new BadRequestError(
      `Cannot mark quest ${formatReference("quest", quest.shortId)} ready: ${this.sentence(release)}.`,
    );
  }

  /**
   * Refuse to mark an epic ready when it is in a draft release, or when a
   * draft quest of it is in one of its own: marking the epic ready marks that
   * quest ready too.
   */
  public async assertEpicReadiable(
    epic: Pick<Epic, "id" | "projectId" | "number" | "releaseId">,
  ): Promise<void> {
    const drafts = await this.releases.findMany({
      where: {
        projectId: { eq: epic.projectId },
        draftAt: { isNotNull: true },
      },
      columns: ["id", "tag", "number"],
    });
    if (drafts.length === 0) return;

    const byId = new Map(drafts.map((release) => [release.id, release]));
    const subject = `Cannot mark Epic ${formatReference("epic", epic.number)} ready`;
    const own = epic.releaseId != null ? byId.get(epic.releaseId) : undefined;
    if (own) {
      throw new BadRequestError(`${subject}: ${this.sentence(own)}.`);
    }

    const [quest] = await this.quests.findMany({
      where: {
        epicId: { eq: epic.id },
        releaseId: { inArray: [...byId.keys()] },
        draftAt: { isNotNull: true },
      },
      columns: ["shortId", "releaseId"],
      orderBy: [{ column: "shortId", direction: "asc" }],
      limit: 1,
    });
    if (!quest) return;
    throw new BadRequestError(
      `${subject}: its quest ${formatReference("quest", quest.shortId)} would become ready too, and ${this.sentence(byId.get(quest.releaseId!)!)}, or take the quest out of it.`,
    );
  }

  /**
   * Refuse to put a quest in a draft release, before anything is written.
   *
   * @param epic the epic the quest is in, or is about to join. A held quest
   *   of a draft epic passes: the epic keeps it a draft, and lists it.
   */
  public assertQuestEnters(
    release: Pick<Release, "tag" | "number">,
    quest: Pick<Quest, "shortId" | "acceptedAt" | "completedAt" | "heldAt">,
    epic: Pick<Epic, "number" | "status"> | undefined,
  ): void {
    const why = this.whyQuestStaysOut(quest, epic);
    if (!why) return;
    throw new BadRequestError(
      `Cannot put quest ${formatReference("quest", quest.shortId)} in release ${this.nameOf(release)}: that release is a draft and holds only drafts, and ${why}.`,
    );
  }

  /**
   * Whether {@link assertQuestEnters} would refuse this quest in a draft
   * release. Reads nothing.
   */
  public keepsOut(
    quest: Pick<Quest, "acceptedAt" | "completedAt" | "heldAt">,
    epic: Pick<Epic, "number" | "status"> | undefined,
  ): boolean {
    return this.whyQuestStaysOut(quest, epic) !== undefined;
  }

  /**
   * Refuse to create a quest in a draft release and in an epic that is not a
   * draft, before anything is written: its epic would make it to do.
   */
  public assertCreatableIn(
    release: Pick<Release, "tag" | "number">,
    epic: Pick<Epic, "number" | "status"> | undefined,
  ): void {
    if (!epic || epic.status === "draft") return;
    throw new BadRequestError(
      `Cannot create a quest of Epic ${formatReference("epic", epic.number)} in release ${this.nameOf(release)}: that release is a draft and holds only drafts, and the epic is ${this.statusOf(epic)}. Nothing was written.`,
    );
  }

  /**
   * Refuse to put an epic in a draft release unless it is a draft and no
   * quest that would follow it has been started or completed. `previous` is
   * the epic's release before the move, which tells a follower from a quest
   * that names a release of its own (`ReleaseCascadeService`).
   */
  public async assertEpicEnters(
    release: Pick<Release, "tag" | "number">,
    epic: Pick<Epic, "id" | "number" | "status">,
    previous: number | null,
  ): Promise<void> {
    const subject = `Cannot put Epic ${formatReference("epic", epic.number)} in release ${this.nameOf(release)}: that release is a draft and holds only drafts`;
    if (epic.status !== "draft") {
      throw new BadRequestError(
        `${subject}, and the epic is ${this.statusOf(epic)}.`,
      );
    }
    const [worked] = await this.quests.findMany({
      where: {
        epicId: { eq: epic.id },
        and: [
          {
            or: [
              { acceptedAt: { isNotNull: true } },
              { completedAt: { isNotNull: true } },
            ],
          },
          previous === null
            ? { releaseId: { isNull: true } }
            : {
                or: [
                  { releaseId: { isNull: true } },
                  { releaseId: { eq: previous } },
                ],
              },
        ],
      },
      columns: ["shortId", "acceptedAt", "completedAt", "heldAt"],
      orderBy: [{ column: "shortId", direction: "asc" }],
      limit: 1,
    });
    if (!worked) return;
    throw new BadRequestError(
      `${subject}, and its quest ${formatReference("quest", worked.shortId)} is ${worked.completedAt ? "completed" : "started"}.`,
    );
  }

  /**
   * {@link assertEpicEnters} for several epics about to move one after the
   * other, so one refused leaves none of them moved. Reads nothing more when
   * the release is not a draft.
   */
  public async assertEpicsEnter(
    releaseId: number,
    epicIds: number[],
  ): Promise<void> {
    const release = await this.releases.findById(releaseId);
    if (!release?.draftAt || epicIds.length === 0) return;
    const rows = await this.epics.findMany({
      where: { id: { inArray: epicIds } },
      orderBy: [{ column: "number", direction: "asc" }],
    });
    for (const epic of rows) {
      if (epic.releaseId === release.id) continue;
      await this.assertEpicEnters(release, epic, epic.releaseId ?? null);
    }
  }

  /**
   * Open a draft release. Answers whether this call opened it, and wrote
   * `edits` with it: one statement, so neither lands without the other.
   */
  public async open(
    release: Pick<Release, "id">,
    edits: ReleaseEdits = {},
  ): Promise<boolean> {
    const ids = await this.releases.updateMany(
      { id: { eq: release.id }, draftAt: { isNotNull: true } },
      { ...edits, draftAt: null },
    );
    return ids.length > 0;
  }

  /**
   * Put an open release back to draft, or refuse, naming what is in the way.
   * Answers whether this call did it, and wrote `edits` with it.
   *
   * What it holds is read first, for the refusal, and tested again by the
   * statement itself: a quest marked ready in between leaves it open.
   */
  public async draft(
    release: Release,
    edits: ReleaseEdits = {},
  ): Promise<boolean> {
    if (release.draftAt) return false;
    const subject = `Cannot put release ${this.nameOf(release)} back to draft`;
    if (release.defaultSince) {
      throw new BadRequestError(
        `${subject}: it is the default release, where finished work lands. Make another one the default, or clear it.`,
      );
    }
    const inTheWay = await this.inTheWay(release);
    if (inTheWay.length > 0) {
      const named = inTheWay.slice(0, ReleaseDraftService.NAMED).join(", ");
      const rest = inTheWay.length - ReleaseDraftService.NAMED;
      throw new BadRequestError(
        `${subject}: a draft release holds only drafts, and it holds ${named}${rest > 0 ? ` and ${rest} more` : ""}. Mark them draft or take them out of it.`,
      );
    }

    const ids = await this.releases.updateMany(
      {
        id: { eq: release.id },
        releasedAt: { isNull: true },
        defaultSince: { isNull: true },
        and: [
          { notExists: this.epics.subquery(this.epicsNotDraft(release.id)) },
          { notExists: this.quests.subquery(this.questsNotDraft(release.id)) },
        ],
      },
      { ...edits, draftAt: this.dt.nowISOString() },
    );
    if (ids.length === 0) {
      throw new ConflictError(
        `${subject}: it changed meanwhile. Read it again.`,
      );
    }
    return true;
  }

  /**
   * The epics and quests of a release that are not drafts, each named with
   * its state.
   */
  protected async inTheWay(release: Pick<Release, "id">): Promise<string[]> {
    const [notDraftEpics, notDraftQuests] = await Promise.all([
      this.epics.findMany({
        where: this.epicsNotDraft(release.id),
        columns: ["number", "status"],
        orderBy: [{ column: "number", direction: "asc" }],
      }),
      this.quests.findMany({
        where: this.questsNotDraft(release.id),
        columns: [
          "shortId",
          "acceptedAt",
          "completedAt",
          "shelvedAt",
          "heldAt",
        ],
        orderBy: [{ column: "shortId", direction: "asc" }],
      }),
    ]);
    return [
      ...notDraftEpics.map(
        (epic) =>
          `Epic ${formatReference("epic", epic.number)} (${this.statusOf(epic)})`,
      ),
      ...notDraftQuests.map(
        (quest) =>
          `quest ${formatReference("quest", quest.shortId)} (${
            quest.completedAt
              ? "completed"
              : quest.acceptedAt
                ? "started"
                : quest.shelvedAt
                  ? "shelved"
                  : quest.heldAt
                    ? "on hold"
                    : "to do"
          })`,
      ),
    ];
  }

  protected epicsNotDraft(releaseId: number) {
    return {
      releaseId: { eq: releaseId },
      status: { ne: "draft" as const },
    };
  }

  /**
   * The quests in a release, named directly or through their epic
   * (`ReleaseContentService`'s membership), that are not drafts.
   */
  protected questsNotDraft(releaseId: number) {
    return {
      draftAt: { isNull: true as const },
      or: [
        { releaseId: { eq: releaseId } },
        {
          releaseId: { isNull: true as const },
          epicId: {
            inArray: this.epics.subquery(
              { releaseId: { eq: releaseId } },
              "id",
            ),
          },
        },
      ],
    };
  }

  protected whyQuestStaysOut(
    quest: Pick<Quest, "acceptedAt" | "completedAt" | "heldAt">,
    epic: Pick<Epic, "number" | "status"> | undefined,
  ): string | undefined {
    if (quest.completedAt) return "the quest is completed";
    if (quest.acceptedAt) return "the quest is started";
    if (epic && epic.status !== "draft") {
      return `the quest belongs to Epic ${formatReference("epic", epic.number)}, which is ${this.statusOf(epic)}`;
    }
    if (quest.heldAt && !epic) {
      return "the quest is on hold: lift the hold first";
    }
    return undefined;
  }

  protected statusOf(epic: Pick<Epic, "status">): string {
    return epic.status.replace("_", " ");
  }
}

/**
 * The fields an edit may write together with a release's state.
 */
export interface ReleaseEdits {
  tag?: string;
  title?: string;
  description?: string;
  targetDate?: string | null;
  dependsOn?: number | null;
}
