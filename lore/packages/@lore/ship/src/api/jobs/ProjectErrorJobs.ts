import { chunkList, ResourceRegistry } from "@lore/core/api";
import { projects } from "@lore/core/schemas";
import { $inject } from "alepha";
import { $job } from "alepha/api/jobs";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import { projectErrors } from "../entities/projectErrors.ts";
import { sigilErrorGroups } from "../entities/sigilErrorGroups.ts";
import { sigils } from "../entities/sigils.ts";
import {
  LiveQuestService,
  type QuestVerificationInstance,
  type QuestVerificationLiveness,
} from "../services/LiveQuestService.ts";
import { ProjectErrorKinds } from "../services/ProjectErrorKinds.ts";
import { ProjectErrorThread } from "../services/ProjectErrorThread.ts";

/**
 * Keeps the errors inbox from growing without bound and verifies linked
 * fix quests after deployment (#Q5388).
 */
export class ProjectErrorJobs {
  /**
   * Milliseconds in an hour — for auto-resolve quiet-window arithmetic.
   */
  protected readonly HOUR_MS = 60 * 60 * 1000;

  /**
   * Milliseconds in a day — for the retention-cutoff arithmetic.
   */
  protected readonly DAY_MS = 24 * 60 * 60 * 1000;

  /**
   * Fallback Errors retention window when a project sets no `retentionDays`.
   */
  protected readonly DEFAULT_RETENTION_DAYS = 30;

  /**
   * Fallback quiet hours after deploy before auto-resolving linked errors
   * when a project sets no `errorAutoResolveHours` (#Q5388).
   */
  protected readonly DEFAULT_AUTO_RESOLVE_HOURS = 24;

  /**
   * Page size for scanning `status LIKE 'quest:%'` rows without tripping
   * `db.unbounded-read`.
   */
  protected readonly LINKED_PAGE_SIZE = 500;

  /**
   * Prefix of `project_errors.status` for errors linked to a quest.
   */
  protected readonly QUEST_STATUS_PATTERN = /^quest:(\d+)$/;

  /**
   * Batch size for CAS `updateMany` statements on `project_errors` (#Q5543),
   * keeping each `OR` predicate well below SQLite's bind-parameter ceiling.
   */
  protected readonly CAS_UPDATE_BATCH_SIZE = 50;

  protected readonly log = $logger();
  protected readonly resources = $inject(ResourceRegistry);
  protected readonly projects = $repository(projects);
  protected readonly projectErrors = $repository(projectErrors);
  protected readonly sigils = $repository(sigils);
  protected readonly errorGroups = $repository(sigilErrorGroups);
  protected readonly liveQuests = $inject(LiveQuestService);
  protected readonly kinds = $inject(ProjectErrorKinds);
  protected readonly dt = $inject(DateTimeProvider);
  protected readonly thread = $inject(ProjectErrorThread);

  /**
   * Hourly purge of stale errors.
   *
   * For each project, deletes `projectErrors` rows whose `lastSeenAt` is older than
   * `project.retentionDays ?? 30` days — but ONLY rows with `status = 'open'`.
   * Resolved errors (`status = 'resolved'`) and quest-forwarded errors
   * (`status` starts with `quest:`) are kept indefinitely as an audit trail
   * (see folio #10 §Errors "Auto-purge").
   *
   * Retention is measured in days/weeks so the exact cadence isn't
   * significant; runs hourly on `0 * * * *`.
   *
   * The window is per project but the statement is not: projects are grouped by
   * the window that applies to them, so this issues one `DELETE` per distinct
   * retention value rather than one per project. See {@link byRetention}.
   */
  public readonly purgeStaleProjectErrors = $job({
    name: "errors.purge-stale",
    description:
      "Deletes open errors with no new occurrence within their project's retention window (30 days by default).",
    cron: "0 * * * *",
    // Two minutes: one DELETE per distinct retention window, so the cost
    // grows with the number of windows rather than with the project count.
    timeout: [2, "minutes"],
    handler: async () => {
      const nowMs = this.dt.nowMillis();
      const allProjects = await this.projects.findMany({
        columns: ["id", "retentionDays"],
      });
      let totalDeleted = 0;

      for (const [retentionDays, projectIds] of this.byRetention(allProjects)) {
        const cutoff = new Date(
          nowMs - retentionDays * this.DAY_MS,
        ).toISOString();

        for (const chunk of chunkList(projectIds)) {
          try {
            // Scoped straight to the projects — an error carries its own
            // `projectId`, so there is no sigil indirection to resolve.
            const purged = await this.projectErrors.deleteMany({
              projectId: { inArray: chunk },
              status: { eq: "open" },
              lastSeenAt: { lt: cutoff },
            });
            totalDeleted += purged.length;
            // A purged error's events cascade; its comments are core's rows
            // and go by hand, chunked (#E185).
            await this.thread.deleteFor(purged.map(Number));
          } catch (err) {
            this.log.warn(
              `Error purge failed for ${chunk.length} project(s) at ${retentionDays}d retention: ${String(err)}`,
            );
          }
        }
      }

      if (totalDeleted > 0) {
        this.log.info(`Purged ${totalDeleted} stale open error(s)`);
      }
    },
  });

  /**
   * Hourly post-deploy verification for sigil errors linked to quests (#Q5388).
   *
   * Shares the existing `0 * * * *` cron trigger so no extra cron slot is
   * added. For every `sigil` error with `status = 'quest:<id>'` whose quest is
   * `completed`:
   *
   * 1. **Regression:** if any non-dirty reporting instance where the fix quest
   *    is live saw the error again after `instance.since`, reopen the error
   *    (`status = 'open'`, `resolvedAt = null`), record `deploy_regressed`, and
   *    post a system comment citing `#Q<shortId>` and the deployed commit SHA.
   * 2. **Auto-resolve:** when the project's `errorAutoResolveHours` (default
   *    24h; `0` disables) has elapsed since `max(instance.since)` across all
   *    reporting instances, `liveness.settled === true`, every reporting sigil
   *    maps to a known non-dirty live instance carrying the fix quest with a
   *    known `since`, and no reporting group recurred after its instance's
   *    `since`, auto-resolve the error (`status = 'resolved'`), record
   *    `deploy_resolved`, and post a system comment citing `#Q<shortId>` and
   *    the deployed commit SHA(s).
   */
  public readonly verifyLiveQuestErrors = $job({
    name: "errors.verify-live-quests",
    description:
      "Auto-resolves quest-linked errors quiet after deployment and reopens errors that recur on live instances.",
    cron: "0 * * * *",
    timeout: [2, "minutes"],
    handler: async () => {
      const nowMs = this.dt.nowMillis();
      const nowIso = new Date(nowMs).toISOString();

      const byProject = await this.loadLinkedSigilErrors();
      if (byProject.size === 0) {
        return;
      }

      const projectIds = [...byProject.keys()];
      const autoResolveByProject = new Map<number, number | null | undefined>();
      for (const chunk of chunkList(projectIds, 500)) {
        const projectRows = await this.projects.findMany({
          where: { id: { inArray: chunk } },
          columns: ["id", "errorAutoResolveHours"],
        });
        for (const p of projectRows) {
          autoResolveByProject.set(p.id, p.errorAutoResolveHours);
        }
      }

      // Batch quest descriptions across all projects via `describeMany`
      // (#Q5543), keeping per-project scoping intact.
      const questIdsByProject = new Map<number, string[]>();
      for (const [projectId, rows] of byProject) {
        questIdsByProject.set(projectId, [
          ...new Set(rows.map((r) => String(r.questId))),
        ]);
      }
      const refsByProject = await this.resources.describeMany(
        "quest",
        questIdsByProject,
      );
      const completedByProject = new Map<
        number,
        Map<number, { id: number; shortId: number }>
      >();
      const candidatesByProject = new Map<number, LinkedSigilError[]>();
      const questShortIdsByProject = new Map<number, number[]>();
      for (const [projectId, rows] of byProject) {
        const completed = new Map<number, { id: number; shortId: number }>();
        for (const ref of refsByProject.get(projectId) ?? []) {
          if (ref.status === "completed") {
            const id = Number(ref.id);
            completed.set(id, { id, shortId: ref.shortId });
          }
        }
        if (completed.size === 0) continue;
        const candidates = rows.filter((r) => completed.has(r.questId));
        if (candidates.length === 0) continue;
        completedByProject.set(projectId, completed);
        candidatesByProject.set(projectId, candidates);
        questShortIdsByProject.set(projectId, [
          ...new Set(candidates.map((r) => completed.get(r.questId)!.shortId)),
        ]);
      }
      if (candidatesByProject.size === 0) {
        return;
      }

      const activeProjectIds = [...candidatesByProject.keys()];
      const [livenessByProject, sigilToProjectId] = await Promise.all([
        this.liveQuests.verificationLivenessMany(questShortIdsByProject),
        this.loadSigilProjects(activeProjectIds),
      ]);

      const allFingerprints = [
        ...new Set(
          [...candidatesByProject.values()].flatMap((rows) =>
            rows.map((r) => r.fingerprint),
          ),
        ),
      ];
      const groupsByProjectAndFp = await this.loadGroupsByProjectAndFingerprint(
        sigilToProjectId,
        allFingerprints,
      );

      const pendingRegressions: PendingRegression[] = [];
      const pendingResolutions: PendingResolution[] = [];

      for (const [projectId, candidates] of candidatesByProject) {
        const liveness = livenessByProject.get(projectId);
        const completedQuests = completedByProject.get(projectId);
        if (!liveness || !completedQuests) continue;
        this.evaluateProjectErrors(
          projectId,
          candidates,
          completedQuests,
          liveness,
          groupsByProjectAndFp,
          autoResolveByProject.get(projectId),
          nowMs,
          pendingRegressions,
          pendingResolutions,
        );
      }

      const { resolved: totalResolved, regressed: totalRegressed } =
        await this.applyVerificationOutcomes(
          pendingRegressions,
          pendingResolutions,
          nowIso,
        );

      if (totalResolved > 0 || totalRegressed > 0) {
        this.log.info(
          `Verified live quest errors: ${totalResolved} auto-resolved, ${totalRegressed} reopened on regression`,
        );
      }
    },
  });

  /**
   * Scans `project_errors` for `status LIKE 'quest:%'` in bounded pages,
   * filtering to `sigil` errors and bucketing by `projectId`.
   */
  protected async loadLinkedSigilErrors(): Promise<
    Map<number, LinkedSigilError[]>
  > {
    const byProject = new Map<number, LinkedSigilError[]>();
    let afterId = 0;

    while (true) {
      const page = await this.projectErrors.findMany({
        where: {
          status: { like: "quest:%" },
          ...(afterId > 0 ? { id: { gt: afterId } } : {}),
        },
        columns: [
          "id",
          "projectId",
          "fingerprint",
          "origin",
          "status",
          "lastSeenAt",
        ],
        orderBy: [{ column: "id", direction: "asc" }],
        limit: this.LINKED_PAGE_SIZE,
      });

      for (const row of page) {
        if (this.kinds.of(row) !== "sigil") {
          continue;
        }
        const match = this.QUEST_STATUS_PATTERN.exec(row.status);
        if (!match) {
          continue;
        }
        const questId = Number.parseInt(match[1] as string, 10);
        if (!Number.isInteger(questId) || questId <= 0) {
          continue;
        }
        const entry: LinkedSigilError = {
          id: row.id,
          projectId: row.projectId,
          fingerprint: row.fingerprint,
          status: row.status,
          lastSeenAt: row.lastSeenAt,
          questId,
        };
        const list = byProject.get(row.projectId);
        if (list) {
          list.push(entry);
        } else {
          byProject.set(row.projectId, [entry]);
        }
      }

      if (page.length < this.LINKED_PAGE_SIZE) {
        break;
      }
      const last = page[page.length - 1];
      if (!last) {
        break;
      }
      afterId = last.id;
    }

    return byProject;
  }

  protected async loadSigilProjects(
    projectIds: readonly number[],
  ): Promise<Map<string, number>> {
    const sigilToProjectId = new Map<string, number>();
    for (const chunk of chunkList(projectIds, 100)) {
      const rows = await this.sigils.findMany({
        where: {
          projectId:
            chunk.length === 1
              ? { eq: chunk[0] as number }
              : { inArray: chunk },
        },
        columns: ["id", "projectId"],
      });
      for (const row of rows) {
        sigilToProjectId.set(row.id, row.projectId);
      }
    }
    return sigilToProjectId;
  }

  protected async loadGroupsByProjectAndFingerprint(
    sigilToProjectId: Map<string, number>,
    fingerprints: readonly string[],
  ): Promise<Map<string, Array<{ sigilId: string; lastSeenAt: string }>>> {
    const out = new Map<
      string,
      Array<{ sigilId: string; lastSeenAt: string }>
    >();
    const sigilIds = [...sigilToProjectId.keys()];
    if (sigilIds.length === 0 || fingerprints.length === 0) {
      return out;
    }
    const sigilsPerProject = new Map<number, number>();
    for (const projectId of sigilToProjectId.values()) {
      sigilsPerProject.set(
        projectId,
        (sigilsPerProject.get(projectId) ?? 0) + 1,
      );
    }
    let maxSigilsPerProject = 1;
    for (const count of sigilsPerProject.values()) {
      if (count > maxSigilsPerProject) maxSigilsPerProject = count;
    }
    const fpChunkSize = Math.min(
      500,
      Math.max(1, Math.floor(1_000 / maxSigilsPerProject)),
    );
    for (const sigilChunk of chunkList(sigilIds, 500)) {
      for (const fpChunk of chunkList(fingerprints, fpChunkSize)) {
        const groupRows = await this.errorGroups.findMany({
          where: {
            fingerprint: { inArray: fpChunk },
            sigilId: { inArray: sigilChunk },
          },
          columns: ["sigilId", "fingerprint", "lastSeenAt"],
        });
        for (const group of groupRows) {
          const projectId = sigilToProjectId.get(group.sigilId);
          if (projectId === undefined) continue;
          const key = `${projectId}\n${group.fingerprint}`;
          const list = out.get(key);
          if (list) {
            list.push(group);
          } else {
            out.set(key, [group]);
          }
        }
      }
    }
    return out;
  }

  protected evaluateProjectErrors(
    projectId: number,
    candidates: readonly LinkedSigilError[],
    completedQuests: Map<number, { id: number; shortId: number }>,
    liveness: QuestVerificationLiveness,
    groupsByProjectAndFp: Map<
      string,
      Array<{ sigilId: string; lastSeenAt: string }>
    >,
    configuredAutoResolveHours: number | null | undefined,
    nowMs: number,
    pendingRegressions: PendingRegression[],
    pendingResolutions: PendingResolution[],
  ): void {
    const sigilToInstanceId = liveness.sigilToInstanceId;
    const quietHours =
      configuredAutoResolveHours ?? this.DEFAULT_AUTO_RESOLVE_HOURS;
    const quietWindowMs = quietHours * this.HOUR_MS;

    for (const row of candidates) {
      const quest = completedQuests.get(row.questId);
      if (!quest) continue;

      const liveByInstance = liveness.byQuest.get(quest.shortId);
      if (!liveByInstance || liveByInstance.size === 0) {
        continue;
      }

      const groups =
        groupsByProjectAndFp.get(`${projectId}\n${row.fingerprint}`) ?? [];
      if (groups.length === 0) {
        continue;
      }

      // 1. Check post-deploy regression across every reporting instance where
      //    the fix quest is live (non-dirty, with a known `since`).
      let regressedInstance: QuestVerificationInstance | undefined;
      for (const group of groups) {
        const instanceId = sigilToInstanceId.get(group.sigilId);
        if (!instanceId) continue;
        const inst = liveByInstance.get(instanceId);
        if (!inst || inst.dirty || !inst.since) continue;
        const lastSeenMs = this.parseMillis(group.lastSeenAt);
        const sinceMs = this.parseMillis(inst.since);
        if (
          lastSeenMs !== undefined &&
          sinceMs !== undefined &&
          lastSeenMs > sinceMs
        ) {
          regressedInstance = inst;
          break;
        }
      }

      if (regressedInstance) {
        pendingRegressions.push({
          projectId,
          row,
          questShortId: quest.shortId,
          instance: regressedInstance,
        });
        continue;
      }

      // 2. Check quiet-window auto-resolve. Disabled when `quietHours === 0`.
      if (quietHours <= 0 || !liveness.settled) {
        continue;
      }

      let maxSinceMs = -Infinity;
      const shas = new Set<string>();
      let allReportingLive = true;

      for (const group of groups) {
        const instanceId = sigilToInstanceId.get(group.sigilId);
        if (!instanceId) {
          // Orphan sigil not attached to any app_instance: refuse to guess.
          allReportingLive = false;
          break;
        }
        const inst = liveByInstance.get(instanceId);
        if (!inst || inst.dirty || !inst.since) {
          // Absent (e.g. never-deployed or not yet deployed), dirty, or
          // missing `since`: refuse to auto-resolve.
          allReportingLive = false;
          break;
        }
        const sinceMs = this.parseMillis(inst.since);
        const lastSeenMs = this.parseMillis(group.lastSeenAt);
        if (
          sinceMs === undefined ||
          lastSeenMs === undefined ||
          lastSeenMs > sinceMs
        ) {
          allReportingLive = false;
          break;
        }
        if (sinceMs > maxSinceMs) {
          maxSinceMs = sinceMs;
        }
        if (inst.commitSha) {
          shas.add(inst.commitSha);
        }
      }

      if (!allReportingLive || maxSinceMs === -Infinity) {
        continue;
      }

      if (nowMs - maxSinceMs < quietWindowMs) {
        continue;
      }

      pendingResolutions.push({
        projectId,
        row,
        questShortId: quest.shortId,
        quietHours,
        shas: [...shas],
      });
    }
  }

  protected async applyVerificationOutcomes(
    pendingRegressions: readonly PendingRegression[],
    pendingResolutions: readonly PendingResolution[],
    nowIso: string,
  ): Promise<{ resolved: number; regressed: number }> {
    const events: Array<{
      errorId: number;
      kind: "deploy_regressed" | "deploy_resolved";
      questId: number;
    }> = [];
    const comments: Array<{
      projectId: number;
      errorId: number;
      body: string;
    }> = [];
    let regressed = 0;
    let resolved = 0;

    for (const batch of chunkList(
      pendingRegressions,
      this.CAS_UPDATE_BATCH_SIZE,
    )) {
      const updated = new Set(
        (
          await this.projectErrors.updateMany(
            {
              or: batch.map(({ row }) => ({
                id: { eq: row.id },
                status: { eq: row.status },
              })),
            },
            { status: "open", resolvedAt: null },
          )
        ).map(Number),
      );
      for (const item of batch) {
        if (!updated.has(item.row.id)) continue;
        regressed += 1;
        events.push({
          errorId: item.row.id,
          kind: "deploy_regressed",
          questId: item.row.questId,
        });
        const shaPart = item.instance.commitSha
          ? ` (commit \`${item.instance.commitSha}\`)`
          : "";
        comments.push({
          projectId: item.projectId,
          errorId: item.row.id,
          body: `Reopened after recurring on ${item.instance.app}/${item.instance.env} following deploy of #Q${item.questShortId}${shaPart}.`,
        });
      }
    }

    for (const batch of chunkList(
      pendingResolutions,
      this.CAS_UPDATE_BATCH_SIZE,
    )) {
      // Race-safe conditional update: requires both `status` and `lastSeenAt`
      // to match the snapshot we read, so a concurrent ingest between read and
      // write is never silently resolved.
      const updated = new Set(
        (
          await this.projectErrors.updateMany(
            {
              or: batch.map(({ row }) => ({
                id: { eq: row.id },
                status: { eq: row.status },
                lastSeenAt: { eq: row.lastSeenAt },
              })),
            },
            { status: "resolved", resolvedAt: nowIso },
          )
        ).map(Number),
      );
      for (const item of batch) {
        if (!updated.has(item.row.id)) continue;
        resolved += 1;
        events.push({
          errorId: item.row.id,
          kind: "deploy_resolved",
          questId: item.row.questId,
        });
        const shaList = item.shas.map((s) => `\`${s}\``).join(", ");
        const shaPart = shaList ? ` (${shaList})` : "";
        comments.push({
          projectId: item.projectId,
          errorId: item.row.id,
          body: `Auto-resolved after ${item.quietHours}h quiet following deploy of #Q${item.questShortId}${shaPart}.`,
        });
      }
    }

    if (events.length > 0) {
      await this.thread.recordMany(events);
    }
    if (comments.length > 0) {
      await this.thread.recordSystemComments(comments);
    }

    return { resolved, regressed };
  }

  protected parseMillis(iso: string): number | undefined {
    const ms = this.dt.of(iso).valueOf();
    return Number.isFinite(ms) ? ms : undefined;
  }

  /**
   * Project ids bucketed by the retention window that applies to them.
   *
   * The cutoff is the only thing that varied per project, so projects sharing a
   * window share a statement instead of issuing one `DELETE` per project in a
   * serial loop. Virtually every project runs on the default window, so in
   * practice this is one statement.
   *
   * The trade is failure granularity: a statement that throws takes its whole
   * batch with it rather than one project, so the warning names the batch
   * instead of a project id. Retention is measured in days — a batch missed
   * this hour is swept the next — so losing per-project isolation costs a log
   * line's precision, not data.
   */
  protected byRetention(
    projects: Array<{ id: number; retentionDays?: number | null }>,
  ): Map<number, number[]> {
    const groups = new Map<number, number[]>();
    for (const project of projects) {
      const days = project.retentionDays ?? this.DEFAULT_RETENTION_DAYS;
      const ids = groups.get(days);
      if (ids) {
        ids.push(project.id);
      } else {
        groups.set(days, [project.id]);
      }
    }
    return groups;
  }
}

interface LinkedSigilError {
  id: number;
  projectId: number;
  fingerprint: string;
  status: string;
  lastSeenAt: string;
  questId: number;
}

interface PendingRegression {
  projectId: number;
  row: LinkedSigilError;
  questShortId: number;
  instance: QuestVerificationInstance;
}

interface PendingResolution {
  projectId: number;
  row: LinkedSigilError;
  questShortId: number;
  quietHours: number;
  shas: string[];
}
