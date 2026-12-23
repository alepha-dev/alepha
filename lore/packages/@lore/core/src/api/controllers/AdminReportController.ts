import { $inject, z } from "alepha";
import { db, pageQuerySchema } from "alepha/orm";
import { $secure } from "alepha/security";
import { $action } from "alepha/server";

import { adminReportResourceSchema } from "../schemas/adminReportResourceSchema.ts";
import { contentReportReasonSchema } from "../schemas/contentReportReasonSchema.ts";
import { contentReportStatusSchema } from "../schemas/contentReportStatusSchema.ts";
import { ReportService } from "../services/ReportService.ts";

/**
 * What members reported, for the admin shell (#Q6165). Each report holds a
 * copy of the content: no action here opens the room or the thread it comes
 * from, and the only files served are those a report lists.
 */
export class AdminReportController {
  protected readonly url = "/admin/reports";
  protected readonly group = "admin:reports";
  protected readonly reports = $inject(ReportService);

  protected readonly params = z.object({ id: z.uuid() });

  public readonly findReports = $action({
    method: "GET",
    path: this.url,
    group: this.group,
    use: [$secure({ permissions: ["admin:report:read"] })],
    description: "List what members reported on this instance, newest first",
    schema: {
      query: pageQuerySchema.extend({
        status: contentReportStatusSchema.optional(),
        reason: contentReportReasonSchema.optional(),
      }),
      response: db.page(adminReportResourceSchema),
    },
    handler: async ({ query }) => await this.reports.page(query),
  });

  public readonly removeReportedContent = $action({
    method: "POST",
    path: `${this.url}/:id/remove`,
    group: this.group,
    use: [$secure({ permissions: ["admin:report:update"] })],
    description:
      "Remove the reported content and its files, and close every report of it",
    schema: { params: this.params, response: adminReportResourceSchema },
    handler: async ({ params, user }) =>
      await this.reports.remove(params.id, user),
  });

  public readonly dismissReport = $action({
    method: "POST",
    path: `${this.url}/:id/dismiss`,
    group: this.group,
    use: [$secure({ permissions: ["admin:report:update"] })],
    description: "Close a report and leave the content where it is",
    schema: { params: this.params, response: adminReportResourceSchema },
    handler: async ({ params, user }) =>
      await this.reports.dismiss(params.id, user),
  });

  public readonly getReportFile = $action({
    method: "GET",
    path: `${this.url}/:id/files/:fileId`,
    group: this.group,
    use: [$secure({ permissions: ["admin:report:read"] })],
    description: "Download a file of a reported message or comment",
    schema: {
      params: this.params.extend({ fileId: z.uuid() }),
      response: z.file(),
    },
    handler: async ({ params }) =>
      await this.reports.file(params.id, params.fileId),
  });
}
