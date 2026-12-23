import { $inject } from "alepha";
import { FileService } from "alepha/api/files";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, type PageQuery } from "alepha/orm";
import { $rateLimit } from "alepha/rate-limit";
import type { UserAccountToken } from "alepha/security";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  TooManyRequestsError,
} from "alepha/server";

import { displayName } from "../../schemas/displayName.ts";
import {
  type ContentReport,
  contentReports,
} from "../entities/contentReports.ts";
import { projects } from "../entities/projects.ts";
import { users } from "../entities/users.ts";
import { ReportNotifications } from "../notifications/ReportNotifications.ts";
import type { AdminReportResource } from "../schemas/adminReportResourceSchema.ts";
import type { ContentReportBody } from "../schemas/contentReportBodySchema.ts";
import type { ContentReportReason } from "../schemas/contentReportReasonSchema.ts";
import type { ContentReportStatus } from "../schemas/contentReportStatusSchema.ts";
import { BestEffort } from "./BestEffort.ts";
import { LoreAudits } from "./LoreAudits.ts";
import { ReportSubjects } from "./ReportSubjects.ts";

/**
 * Reporting what somebody wrote, and what the admins do about it (#Q6165).
 *
 * An admin works from the copy each report holds. They read nothing else of
 * the project: being an admin of the instance opens no room (#Q4538).
 */
export class ReportService {
  protected readonly reports = $repository(contentReports);
  protected readonly projects = $repository(projects);
  protected readonly users = $repository(users);
  protected readonly subjects = $inject(ReportSubjects);
  protected readonly notifications = $inject(ReportNotifications);
  protected readonly files = $inject(FileService);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly bestEffort = $inject(BestEffort);
  protected readonly audits = $inject(LoreAudits);

  /**
   * Each report mails every admin: enough for somebody cleaning up a bad
   * afternoon, not for a script.
   */
  protected readonly limit = $rateLimit({
    name: "content:report",
    limit: 20,
    window: [1, "hour"],
    key: (userId: string) => userId,
  });

  /**
   * Record a report with a copy of what it is about, then tell the admins.
   * Reporting the same thing again while the first report is open changes
   * nothing.
   */
  public async report(
    input: ContentReportBody,
    reporter: UserAccountToken,
  ): Promise<void> {
    const subject = this.subjects.get(input.kind);
    if (!subject) {
      throw new NotFoundError("Nothing to report here");
    }
    const content = await subject.load(input.id, reporter);
    if (content.authorId === reporter.id && !content.bot) {
      throw new BadRequestError("You cannot report what you wrote yourself");
    }
    const existing = await this.reports.findOne({
      where: {
        kind: { eq: input.kind },
        targetId: { eq: input.id },
        reporterId: { eq: reporter.id },
        status: { eq: "open" },
      },
    });
    if (existing) return;
    if (!(await this.limit.consume(reporter.id)).allowed) {
      throw new TooManyRequestsError(
        "You sent many reports in a short time. Try again in an hour.",
      );
    }

    const files = content.fileIds.length
      ? await this.files.fileRepository.findMany({
          where: { id: { inArray: content.fileIds } },
        })
      : [];
    const report = await this.reports.create({
      projectId: content.projectId,
      kind: input.kind,
      targetId: input.id,
      place: content.place.slice(0, 100),
      reporterId: reporter.id,
      ...(content.authorId ? { reportedUserId: content.authorId } : {}),
      ...(content.bot ? { bot: content.bot.slice(0, 100) } : {}),
      reason: input.reason,
      ...(input.note ? { note: input.note } : {}),
      content: content.body,
      ...(files.length
        ? {
            files: files.map((file) => ({
              id: file.id,
              name: file.name,
              mimeType: file.mimeType,
              size: file.size,
            })),
          }
        : {}),
      status: "open",
    });
    // The report is kept whatever happens to the message about it.
    await this.bestEffort.run("Telling the admins of a report", async () => {
      const project = await this.projects.findById(content.projectId);
      await this.notifications.notify(report, project?.title ?? "a project");
    });
  }

  /**
   * One page of reports for the admin shell, newest first.
   */
  public async page(
    query: PageQuery & {
      status?: ContentReportStatus;
      reason?: ContentReportReason;
    },
  ) {
    query.sort ??= "-createdAt";
    const result = await this.reports.paginate(
      query,
      {
        where: {
          ...(query.status ? { status: { eq: query.status } } : {}),
          ...(query.reason ? { reason: { eq: query.reason } } : {}),
        },
      },
      { count: true },
    );
    return { ...result, content: await this.toResources(result.content) };
  }

  /**
   * Remove the reported content, and settle every open report of it.
   */
  public async remove(
    id: string,
    admin: UserAccountToken,
  ): Promise<AdminReportResource> {
    const report = await this.open(id);
    await this.subjects.get(report.kind)?.remove(report.targetId);
    await this.reports.updateMany(
      {
        kind: { eq: report.kind },
        targetId: { eq: report.targetId },
        status: { eq: "open" },
      },
      this.resolution("removed", admin),
    );
    return await this.settled(report, "remove", admin);
  }

  /**
   * Leave the content where it is, and close this report. Another person's
   * stays open: it may hold another copy, taken before an edit.
   */
  public async dismiss(
    id: string,
    admin: UserAccountToken,
  ): Promise<AdminReportResource> {
    const report = await this.open(id);
    // Only while it is open: another admin may have removed the content since
    // it was read.
    const dismissed = await this.reports.updateMany(
      { id: { eq: report.id }, status: { eq: "open" } },
      this.resolution("dismissed", admin),
    );
    if (dismissed.length === 0) {
      throw new ConflictError("This report was answered already");
    }
    return await this.settled(report, "dismiss", admin);
  }

  /**
   * A file of a report, for the admin who judges it: one the report lists,
   * and none other. A 404 once the file is gone.
   */
  public async file(id: string, fileId: string) {
    const report = await this.reports.findById(id);
    if (!report?.files?.some((file) => file.id === fileId)) {
      throw new NotFoundError("File not found");
    }
    return await this.files.streamFile(await this.files.getFileById(fileId));
  }

  protected resolution(
    status: Exclude<ContentReportStatus, "open">,
    admin: UserAccountToken,
  ) {
    return {
      status,
      resolvedAt: this.dateTime.nowISOString(),
      resolvedBy: admin.id,
    };
  }

  protected async open(id: string): Promise<ContentReport> {
    const report = await this.reports.findById(id);
    if (!report) {
      throw new NotFoundError("Report not found");
    }
    if (report.status !== "open") {
      throw new ConflictError("This report was answered already");
    }
    return report;
  }

  /**
   * The audit names the report and never quotes the content.
   */
  protected async settled(
    report: ContentReport,
    action: "remove" | "dismiss",
    admin: UserAccountToken,
  ): Promise<AdminReportResource> {
    await this.audits.report.logSuccess(action, {
      ...this.audits.actor(admin),
      resourceType: "report",
      resourceId: report.id,
      description: `${report.place}, reported for ${report.reason}`,
    });
    const [resource] = await this.toResources([
      await this.reports.getById(report.id),
    ]);
    return resource!;
  }

  /**
   * The people and the projects of a whole page, in one read each.
   */
  protected async toResources(
    rows: ContentReport[],
  ): Promise<AdminReportResource[]> {
    if (rows.length === 0) return [];
    const userIds = rows.flatMap((row) =>
      [row.reporterId, row.reportedUserId, row.resolvedBy].filter(
        (id): id is string => !!id,
      ),
    );
    const [people, titles] = await Promise.all([
      userIds.length
        ? this.users.findMany({
            where: { id: { inArray: [...new Set(userIds)] } },
          })
        : [],
      this.projects.findMany(
        {
          where: {
            id: { inArray: [...new Set(rows.map((row) => row.projectId))] },
          },
          columns: ["id", "title"],
        },
        { force: true },
      ),
    ]);
    const personOf = (id: string | null | undefined) => {
      const user = people.find((it) => it.id === id);
      return user
        ? { id: user.id, name: displayName(user, user.id) }
        : undefined;
    };
    return rows.map((row) => {
      const reporter = personOf(row.reporterId);
      const reported = personOf(row.reportedUserId);
      const resolvedBy = personOf(row.resolvedBy);
      return {
        id: row.id,
        createdAt: row.createdAt,
        kind: row.kind,
        place: row.place,
        project: {
          id: row.projectId,
          title: titles.find((it) => it.id === row.projectId)?.title ?? "",
        },
        reason: row.reason,
        ...(row.note ? { note: row.note } : {}),
        status: row.status,
        ...(reporter ? { reporter } : {}),
        ...(reported ? { reported } : {}),
        ...(row.bot ? { bot: row.bot } : {}),
        content: row.content,
        files: (row.files ?? []).map((file) => ({
          ...file,
          url: `/api/admin/reports/${row.id}/files/${file.id}`,
        })),
        ...(row.resolvedAt ? { resolvedAt: row.resolvedAt } : {}),
        ...(resolvedBy ? { resolvedBy } : {}),
      };
    });
  }
}
