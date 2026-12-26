import { JobKeyService, ProjectController } from "@lore/core/api";
import { ProjectTools } from "@lore/core/mcp";
import { formatReference } from "@lore/core/schemas";
import { $inject } from "alepha";
import { $tool } from "alepha/mcp";
import { BadRequestError, NotFoundError } from "alepha/server";

import { EpicController } from "../../api/controllers/EpicController.ts";
import { QuestController } from "../../api/controllers/QuestController.ts";
import { ReleaseController } from "../../api/controllers/ReleaseController.ts";
import type { ReleaseResource } from "../../api/schemas/releaseResourceSchema.ts";
import {
  releaseAttachParamsSchema,
  releaseAttachResultSchema,
  releaseChangelogParamsSchema,
  releaseChangelogResultSchema,
  releaseCreateParamsSchema,
  releaseCreateResultSchema,
  releaseDeleteParamsSchema,
  releaseDeleteResultSchema,
  releaseDetachParamsSchema,
  releaseDetachResultSchema,
  releaseGetParamsSchema,
  releaseGetResultSchema,
  releaseListParamsSchema,
  releaseListResultSchema,
  releasePublishParamsSchema,
  releasePublishResultSchema,
  releaseSetDefaultParamsSchema,
  releaseSetDefaultResultSchema,
  releaseUpdateParamsSchema,
  releaseUpdateResultSchema,
} from "../schemas/releaseSchemas.ts";

/**
 * MCP tools for releases.
 *
 * MCP is Lore's primary consumer, so the release surface has to be reachable
 * from an agent session or the feature does not exist for the way this project
 * is actually run.
 *
 * ⚠️ **A release is named by its TAG, everywhere here.** An agent writes
 * `0.28.0`, not `3`. `release_attach` / `release_detach` still name the EPIC or
 * the QUEST by its own per-project number, the way `quest_update`'s
 * `epic_number` does — only the release is named by tag.
 *
 * The `milestone_*` tools this replaces are gone with no aliases. The only
 * consumers are agent sessions in this repo and they read the tool list every
 * time; an alias that outlives the concept is worse than a rename an agent
 * notices once.
 */
export class ReleaseTools {
  protected readonly releaseController = $inject(ReleaseController);
  protected readonly jobKeys = $inject(JobKeyService);
  protected readonly projectController = $inject(ProjectController);
  protected readonly epicController = $inject(EpicController);
  protected readonly questController = $inject(QuestController);
  protected readonly projectTools = $inject(ProjectTools);

  /**
   * Resolve project ID from params (by ID or name).
   */
  protected async resolveProjectId(
    project?: number,
    projectName?: string,
  ): Promise<number> {
    // One implementation, in `ProjectTools`. See the note there.
    return await this.projectTools.resolveProjectId(project, projectName);
  }

  /**
   * Resolve a `(project, tag)` pair to the release itself.
   *
   * Case-sensitive, because a tag's case is preserved so it can match
   * `artifacts.tag` byte for byte — see `releaseTagSchema`.
   */
  protected async resolveRelease(params: {
    tag: string;
    project?: number;
    project_name?: string;
  }): Promise<ReleaseResource> {
    const releases = await this.releasesOf(
      await this.resolveProjectId(params.project, params.project_name),
    );
    return this.byTag(releases, params.tag);
  }

  protected async releasesOf(projectId: number): Promise<ReleaseResource[]> {
    return await this.releaseController.getReleases({ params: { projectId } });
  }

  protected byTag(releases: ReleaseResource[], tag: string): ReleaseResource {
    const found = releases.find((release) => release.tag === tag);
    if (!found) {
      throw new NotFoundError(`Release '${tag}' not found in this project`);
    }
    return found;
  }

  /**
   * `dependsOn_tag` as the API takes it: absent leaves the link alone, an
   * empty string clears it.
   */
  protected async dependsOn(
    projectId: number,
    tag: string | undefined,
  ): Promise<{ dependsOn?: number | null }> {
    if (tag === undefined) return {};
    if (tag === "") return { dependsOn: null };
    const release = this.byTag(await this.releasesOf(projectId), tag);
    return { dependsOn: release.id };
  }

  /**
   * @param releases the project's releases, which the predecessor is named
   *   from.
   */
  protected row(release: ReleaseResource, releases: ReleaseResource[]) {
    const predecessor =
      release.dependsOn != null
        ? releases.find((it) => it.id === release.dependsOn)
        : undefined;
    return {
      number: release.number,
      tag: release.tag,
      title: release.title,
      description: release.description,
      targetDate: release.targetDate,
      releasedAt: release.releasedAt,
      draftAt: release.draftAt,
      defaultSince: release.defaultSince,
      dependsOn_tag: predecessor
        ? (predecessor.tag ?? formatReference("release", predecessor.number))
        : undefined,
      dependsOn_releasedAt: predecessor?.releasedAt,
      progress: release.progress,
      createdAt: release.createdAt,
    };
  }

  /**
   * Re-read a release after a write, so the result carries the fresh rollup
   * rather than the row the mutation happened to return.
   */
  protected async reread(projectId: number, id: number) {
    const releases = await this.releasesOf(projectId);
    const found = releases.find((release) => release.id === id);
    if (!found) throw new NotFoundError("Release not found");
    return this.row(found, releases);
  }

  release_list = $tool({
    description:
      "List every release in a project: draft, open and published. A release HOLDS the epics and quests assigned to it: membership is an assignment, not a time window, and nothing is in a release because it happened to be finished while the release was open. " +
      "SEVERAL RELEASES ARE OPEN AT ONCE and that is the normal state - `0.28.0`, `1.0.0` and `1.1.0` coexist, and a hotfix is a new release beside the one it patches rather than a state on it. " +
      "Sorted by release number ASCENDING, never by tag: `0.10.0` sorts before `0.9.0` as text. Each entry carries its tag, its target date, whether it has been published, the progress rollup, and `defaultSince` on the ONE release (if any) the project's unfiled work lands in. " +
      "A release may depend on another (`dependsOn_tag`): until that one is published (`dependsOn_releasedAt`), no quest of the release can be accepted. " +
      "`draftAt` marks a DRAFT release, planned for later: it holds only draft epics and quests, and none can be marked ready or accepted until it is opened (release_update with `draft: false`).",
    title: "List releases",
    annotations: { readOnlyHint: true, idempotentHint: true },
    schema: {
      params: releaseListParamsSchema,
      result: releaseListResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.resolveProjectId(
        params.project,
        params.project_name,
      );
      const releases = await this.releasesOf(projectId);

      return {
        releases: [...releases]
          .sort((a, b) => a.number - b.number)
          .map((release) => this.row(release, releases)),
      };
    },
  });

  release_get = $tool({
    description:
      "One release by tag, with the epics attached to it (each with its own progress inside this release) and the quests attached directly. This is what 'what is in 0.28.0' means. " +
      "A published release reports its FROZEN progress counts: they are what it shipped, not what its quests say today. " +
      "`defaultSince` is present when this is the release a completed quest lands in when nobody said where it should go. " +
      "`dependsOn_tag` names the release it depends on, if any: while `dependsOn_releasedAt` is absent, none of its quests can be accepted. " +
      "`draftAt` present: the release is a draft, and nothing in it can be marked ready or accepted until it is opened.",
    title: "Get release",
    annotations: { readOnlyHint: true, idempotentHint: true },
    schema: {
      params: releaseGetParamsSchema,
      result: releaseGetResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.resolveProjectId(
        params.project,
        params.project_name,
      );
      const releases = await this.releasesOf(projectId);
      const release = this.byTag(releases, params.tag);
      const contents = await this.releaseController.getReleaseContents({
        params: { id: release.id },
      });
      // No quest born of outside text nobody confirmed, under a job key
      // (#Q4287).
      const hidden = await this.jobKeys.hiddenFor(projectId);

      return {
        ...this.row(release, releases),
        epics: contents.epics.map((epic) => ({
          number: epic.number,
          title: epic.title,
          status: epic.status,
          completed: epic.completed,
          total: epic.total,
        })),
        // Mapped field by field rather than passed through. The endpoint
        // also carries `id`, `acceptedAt` and `shelvedAt` now, for the
        // release page's own rows; an agent reading a release wants the
        // reference and the title, and a tool result is a token budget.
        looseQuests: contents.looseQuests
          .filter((quest) => !hidden?.quests.has(quest.shortId))
          .map((quest) => ({
            shortId: quest.shortId,
            title: quest.title,
            area: quest.area,
            priority: quest.priority,
            completedAt: quest.completedAt,
          })),
      };
    },
  });

  release_set_default = $tool({
    description:
      "Point this project's intake at a release: from then on, a quest completed WITHOUT a release of its own, and inheriting none from its epic, lands in it, and an epic begun without a release takes it and carries it down to its own release-less quests. " +
      "⚠️ **Omit `tag` to CLEAR the default**, leaving the project with none - a normal state, and where every project starts. Exactly one release per project may be the default, and setting one clears the previous in the same write. " +
      "A quality-of-life fallback, never a plan: everything can still be attached by hand with release_attach and quest_update's `release_tag`, and a hotfix is still a release beside the one it patches. " +
      "A DRAFT release opens as it becomes the default, by this call or handed on by a publish; its quests and epics stay drafts, each marked ready as usual. " +
      "A PUBLISHED release is refused. Publishing the default hands it on to the next open release (the lowest one above it whose patch is 0: the next minor, else the next major; never a patch, a prerelease or a named tag), or clears it when there is none, because a published release cannot accept anything. " +
      "Creating a release never makes it the default, and a project with no default never gets one on its own: only this call starts one.",
    title: "Set the default release",
    annotations: { readOnlyHint: false, idempotentHint: true },
    schema: {
      params: releaseSetDefaultParamsSchema,
      result: releaseSetDefaultResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.resolveProjectId(
        params.project,
        params.project_name,
      );
      // `resolveRelease` turns an unknown tag into a 404 naming it, which is
      // the answer an agent needs; omitting the tag is the clear.
      const release = params.tag
        ? await this.resolveRelease({ ...params, tag: params.tag })
        : undefined;

      const releases = await this.releaseController.setDefaultRelease({
        params: { projectId },
        body: { releaseId: release?.id ?? null },
      });

      const now = releases.find((it) => it.defaultSince);
      return now ? { tag: now.tag, defaultSince: now.defaultSince } : {};
    },
  });

  release_create = $tool({
    description:
      "Create a release. The tag is required and is the release's identity: `0.28.0`, `demo-1`, `v1.0.0-rc.1`. Title and description are optional and the title defaults to the tag. " +
      "Any number of releases may be open at once, so this never has to wait for another one to be published. " +
      "To chain the work instead, `dependsOn_tag` names a release of the project that must be published before any quest of this one can be accepted. " +
      "`draft: true` creates it as a draft, for work nobody should start yet: what is put in it is a draft and stays one until the release is opened.",
    title: "Create release",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: releaseCreateParamsSchema,
      result: releaseCreateResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.resolveProjectId(
        params.project,
        params.project_name,
      );
      const created = await this.releaseController.createRelease({
        params: { projectId },
        body: {
          tag: params.tag,
          title: params.title,
          description: params.description,
          targetDate: params.targetDate,
          ...(await this.dependsOn(projectId, params.dependsOn_tag)),
          draft: params.draft,
        },
      });

      return await this.reread(projectId, created.id);
    },
  });

  release_update = $tool({
    description:
      "Edit a release that is not published: its tag, title, description, target date, the release it depends on, or whether it is a draft. `draft: false` opens a draft release, whose quests and epics stay drafts, each then marked ready as usual; `draft: true` puts an open one back to draft, refused while it is the default or holds anything but drafts, naming what is in the way. Refused once the release has been published - what a published release says is its record. " +
      "⚠️ Changing the tag MOVES the release's URL (`/<project>/releases/<tag>`) and breaks every link already shared to it. There is no redirect and no tag history. The UI puts a confirmation in front of this; you have none, so only retag when that is what was actually asked for.",
    title: "Update release",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: releaseUpdateParamsSchema,
      result: releaseUpdateResultSchema,
    },
    handler: async ({ params }) => {
      const release = await this.resolveRelease(params);
      await this.releaseController.updateRelease({
        params: { id: release.id },
        body: {
          ...(params.new_tag !== undefined ? { tag: params.new_tag } : {}),
          ...(params.title !== undefined ? { title: params.title } : {}),
          ...(params.description !== undefined
            ? { description: params.description }
            : {}),
          // An empty string clears the estimate; `null` is what the API takes
          // for that, and an omitted key means leave alone.
          ...(params.targetDate !== undefined
            ? { targetDate: params.targetDate || null }
            : {}),
          ...(await this.dependsOn(release.projectId, params.dependsOn_tag)),
          ...(params.draft !== undefined ? { draft: params.draft } : {}),
        },
      });

      return await this.reread(release.projectId, release.id);
    },
  });

  release_publish = $tool({
    description:
      "Publish a release: stamps its release date and FREEZES both its changelog and its four progress counts onto the row. " +
      "A DRAFT release is refused: open it first (release_update with `draft: false`). " +
      "ONE-WAY. Afterwards nothing can be attached or detached, the release cannot be edited, and the counts are never recomputed - so completing a quest next month does not rewrite what this release shipped. There is no way back. " +
      "If this release is the project's DEFAULT, the default moves to the next open release (the next minor, else the next major; never a patch, a prerelease or a named tag), or is cleared when there is none; `release_list` shows where it went. Publishing any other release leaves the default alone. " +
      "To ship a fix, create the next release beside this one and publish that.",
    title: "Publish release",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: releasePublishParamsSchema,
      result: releasePublishResultSchema,
    },
    handler: async ({ params }) => {
      const release = await this.resolveRelease(params);
      await this.releaseController.publishRelease({
        params: { id: release.id },
        body: { title: params.title },
      });

      return await this.reread(release.projectId, release.id);
    },
  });

  release_attach = $tool({
    description:
      "Put an epic or a quest in a release. Pass `epic_number` for an epic or `quest_shortId` for loose work; each is named by its own per-project number, only the release is named by tag. " +
      "An epic belongs to at most one release, so attaching it here takes it out of whichever release it was in. Refused when the release has been published. " +
      "A DRAFT release holds only drafts: a to-do quest put in it becomes a draft, and a quest started, completed or on hold, or an epic that is not a draft, is refused. " +
      "⚠️ An epic carries its QUESTS with it: every quest in the epic that has no release of its own, or that was in the epic's previous one, is put in this release, and a quest filed into the epic later inherits it too. A quest that NAMES a different release keeps it - a quest may deliberately ship later than its epic - and the result counts those under `kept` so the disagreement is visible.",
    title: "Attach to release",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: releaseAttachParamsSchema,
      result: releaseAttachResultSchema,
    },
    handler: async ({ params }) => {
      const release = await this.resolveRelease(params);
      await this.move(release, params, release.id);
      return { ok: true, tag: release.tag ?? "" };
    },
  });

  release_detach = $tool({
    description:
      "Take an epic or a quest out of a release, leaving it in no release at all. Refused when the release has been published: a published release's contents are its record, and removing something would quietly edit what it shipped. " +
      "⚠️ Detaching an EPIC takes its quests out with it, the same way attaching puts them in: a cascade that only ever added would leave the epic and its quests disagreeing one release later. Only the quests that were following it - a quest naming a different release keeps it.",
    title: "Detach from release",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: releaseDetachParamsSchema,
      result: releaseDetachResultSchema,
    },
    handler: async ({ params }) => {
      const release = await this.resolveRelease(params);
      await this.move(release, params, null);
      return { ok: true, tag: release.tag ?? "" };
    },
  });

  release_changelog = $tool({
    description:
      "The release's changelog as Markdown: an epic heading per attached epic, then the loose quests under the area they were done in. Only COMPLETED quests appear - planned work is in the release without being in its changelog, and `release_get` is what reports both sides. " +
      "Computed live while the release is open; once published it is the frozen snapshot of what it shipped and does not move again.",
    title: "Release changelog",
    annotations: { readOnlyHint: true, idempotentHint: true },
    schema: {
      params: releaseChangelogParamsSchema,
      result: releaseChangelogResultSchema,
    },
    handler: async ({ params }) => {
      const release = await this.resolveRelease(params);
      const result = await this.releaseController.getReleaseChangelog({
        params: { id: release.id },
      });
      // A line naming a quest born of outside text nobody confirmed is left
      // out under a job key (#Q4287).
      const hidden = await this.jobKeys.hiddenFor(
        await this.resolveProjectId(params.project, params.project_name),
      );
      const markdown = hidden?.quests.size
        ? result.markdown
            .split("\n")
            .filter(
              (line) =>
                ![...line.matchAll(/#Q(\d+)\b/g)].some((it) =>
                  hidden.quests.has(Number(it[1])),
                ),
            )
            .join("\n")
        : result.markdown;

      return {
        markdown,
        frozen: !!release.releasedAt,
        stats: result.stats,
      };
    },
  });

  release_delete = $tool({
    description:
      "Delete a release. The epics and quests in it are detached, never deleted. On a published release this also deletes its frozen changelog and progress counts, which exist nowhere else. Deleting the project's default release leaves it with no default until one is set.",
    title: "Delete release",
    annotations: { readOnlyHint: false, destructiveHint: true },
    schema: {
      params: releaseDeleteParamsSchema,
      result: releaseDeleteResultSchema,
    },
    handler: async ({ params }) => {
      const release = await this.resolveRelease(params);
      await this.releaseController.deleteRelease({
        params: { id: release.id },
      });
      return { ok: true };
    },
  });

  /**
   * Attach (`releaseId` set) or detach (`null`), for whichever of the two
   * targets the caller named.
   *
   * Shared by `release_attach` and `release_detach` because they differ in
   * exactly one value. The refusal on a published release lives in
   * `ReleaseAttachmentService`, which both write paths below call.
   */
  protected async move(
    release: ReleaseResource,
    params: { epic_number?: number; quest_shortId?: number },
    releaseId: number | null,
  ): Promise<void> {
    if (params.epic_number == null && params.quest_shortId == null) {
      throw new BadRequestError(
        "Pass `epic_number` or `quest_shortId` to say what to move.",
      );
    }

    if (params.epic_number != null) {
      const epic = await this.epicController.getEpicByNumber({
        params: { projectId: release.projectId, number: params.epic_number },
      });
      await this.epicController.updateEpic({
        params: { id: epic.id },
        body: { releaseId },
      });
    }

    if (params.quest_shortId != null) {
      const quest = await this.questController.getQuestByShortId({
        params: {
          projectId: release.projectId,
          shortId: params.quest_shortId,
        },
      });
      await this.questController.updateQuestById({
        params: { id: quest.id },
        body: { releaseId },
      });
    }
  }
}
