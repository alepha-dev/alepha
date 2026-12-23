import { $inject } from "alepha";
import { $secure } from "alepha/security";
import { $action, okSchema } from "alepha/server";

import { contentReportBodySchema } from "../schemas/contentReportBodySchema.ts";
import { ReportService } from "../services/ReportService.ts";

/**
 * Reporting a message or a comment to the instance's admins (#Q6165).
 *
 * Any signed-in account: what it may report is what it may read, decided by
 * the package that owns the content (`ReportSubject.load`). A feedback
 * thread is open to a reporter who is no member of the project, so there is
 * no membership to gate on.
 */
export class ReportController {
  protected readonly reports = $inject(ReportService);

  reportContent = $action({
    use: [$secure()],
    method: "POST",
    path: "/reports",
    description:
      "Report a message or a comment to the admins of this Lore, with a reason. They receive a copy of it.",
    schema: {
      body: contentReportBodySchema,
      response: okSchema,
    },
    handler: async ({ body, user }) => {
      await this.reports.report(body, user);
      return { ok: true };
    },
  });
}
