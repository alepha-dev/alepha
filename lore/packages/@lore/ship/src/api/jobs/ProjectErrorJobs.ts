import { chunkList, ResourceRegistry } from "@lore/core/api";
import { projects } from "@lore/core/schemas";
import { $inject } from "alepha";
import { $job } from "alepha/api/jobs";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository, DbEntityNotFoundError } from "alepha/orm";

import { appInstances } from "../entities/appInstances.ts";
import { projectErrors } from "../entities/projectErrors.ts";
import { sigilErrorGroups } from "../entities/sigilErrorGroups.ts";
import { sigils } from "../entities/sigils.ts";
import {
  LiveQuestService,
  type QuestVerificationInstance,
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

  protected readonly log = $logger();
  protected readonly resources = $inject(ResourceRegistry);
  protected readonly projects = $repository(projects);
  protected readonly projectErrors = $repository(projectErrors);
  protected readonly sigils = $repository(sigils);
  protected readonly errorGroups = $repository(sigilErrorGroups);
  protected readonly appInstances = $repository(appInstances);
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
      const projectRows = await this.projects.findMany({
        where: { id: { inArray: projectIds } },
        columns: ["id", "errorAutoResolveHours"],
      });
      const autoResolveByProject = new Map(
        projectRows.map((p) => [p.id, p.errorAutoResolveHours]),
      );

      let totalResolved = 0;
      let totalRegressed = 0;

      for (const [projectId, rows] of byProject) {
        try {
          const outcome = await this.verifyProjectErrors(
            projectId,
            rows,
            autoResolveByProject.get(projectId),
            nowMs,
            nowIso,
          );
          totalResolved += outcome.resolved;
          totalRegressed += outcome.regressed;
        } catch (err) {
          this.log.warn(
            `Post-deploy error verification failed for project ${projectId}: ${String(err)}`,
          );
        }
      }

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

  protected async verifyProjectErrors(
    projectId: number,
    rows: LinkedSigilError[],
    configuredAutoResolveHours: number | null | undefined,
    nowMs: number,
    nowIso: string,
  ): Promise<{ resolved: number; regressed: number }> {
    const questIds = [...new Set(rows.map((r) => r.questId))];
    const refs = await this.resources.describe(
      "quest",
      projectId,
      questIds.map(String),
    );
    const completedQuests = new Map<number, { id: number; shortId: number }>();
    for (const ref of refs) {
      if (ref.status === "completed") {
        completedQuests.set(Number(ref.id), {
          id: Number(ref.id),
          shortId: ref.shortId,
        });
      }
    }
    if (completedQuests.size === 0) {
      return { resolved: 0, regressed: 0 };
    }

    const candidates = rows.filter((r) => completedQuests.has(r.questId));
    const completedShortIds = [
      ...new Set([...completedQuests.values()].map((q) => q.shortId)),
    ];

    const [liveness, instances] = await Promise.all([
      this.liveQuests.verificationLiveness(projectId, completedShortIds),
      this.appInstances.findMany({
        where: { projectId: { eq: projectId } },
        columns: ["id", "sigilId"],
      }),
    ]);

    const sigilToInstanceId = new Map<string, string>();
    for (const inst of instances) {
      if (inst.sigilId) {
        sigilToInstanceId.set(inst.sigilId, inst.id);
      }
    }

    const fingerprints = [...new Set(candidates.map((r) => r.fingerprint))];
    const groupRows = await this.errorGroups.findMany({
      where: {
        fingerprint: { inArray: fingerprints },
        sigilId: {
          inArray: this.sigils.subquery({ projectId: { eq: projectId } }, "id"),
        },
      },
      columns: ["sigilId", "fingerprint", "lastSeenAt"],
    });

    const groupsByFingerprint = new Map<
      string,
      Array<{ sigilId: string; lastSeenAt: string }>
    >();
    for (const group of groupRows) {
      const list = groupsByFingerprint.get(group.fingerprint);
      if (list) {
        list.push(group);
      } else {
        groupsByFingerprint.set(group.fingerprint, [group]);
      }
    }

    const quietHours =
      configuredAutoResolveHours ?? this.DEFAULT_AUTO_RESOLVE_HOURS;
    const quietWindowMs = quietHours * this.HOUR_MS;

    let resolved = 0;
    let regressed = 0;

    for (const row of candidates) {
      const quest = completedQuests.get(row.questId);
      if (!quest) continue;

      const liveByInstance = liveness.byQuest.get(quest.shortId);
      if (!liveByInstance || liveByInstance.size === 0) {
        continue;
      }

      const groups = groupsByFingerprint.get(row.fingerprint) ?? [];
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
        const reopened = await this.projectErrors
          .updateOne(
            { id: { eq: row.id }, status: { eq: row.status } },
            { status: "open", resolvedAt: null },
          )
          .catch((error: unknown) => {
            if (!(error instanceof DbEntityNotFoundError)) throw error;
            return undefined;
          });
        if (reopened) {
          regressed += 1;
          await this.thread.record(row.id, "deploy_regressed", {
            questId: row.questId,
          });
          const shaPart = regressedInstance.commitSha
            ? ` (commit \`${regressedInstance.commitSha}\`)`
            : "";
          await this.thread.recordSystemComment(
            projectId,
            row.id,
            `Reopened after recurring on ${regressedInstance.app}/${regressedInstance.env} following deploy of #Q${quest.shortId}${shaPart}.`,
          );
        }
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

      // Race-safe conditional update: requires both `status` and `lastSeenAt`
      // to match the snapshot we read, so a concurrent ingest between read and
      // write is never silently resolved.
      const resolvedRow = await this.projectErrors
        .updateOne(
          {
            id: { eq: row.id },
            status: { eq: row.status },
            lastSeenAt: { eq: row.lastSeenAt },
          },
          { status: "resolved", resolvedAt: nowIso },
        )
        .catch((error: unknown) => {
          if (!(error instanceof DbEntityNotFoundError)) throw error;
          return undefined;
        });

      if (resolvedRow) {
        resolved += 1;
        await this.thread.record(row.id, "deploy_resolved", {
          questId: row.questId,
        });
        const shaList = [...shas].map((s) => `\`${s}\``).join(", ");
        const shaPart = shaList ? ` (${shaList})` : "";
        await this.thread.recordSystemComment(
          projectId,
          row.id,
          `Auto-resolved after ${quietHours}h quiet following deploy of #Q${quest.shortId}${shaPart}.`,
        );
      }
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
