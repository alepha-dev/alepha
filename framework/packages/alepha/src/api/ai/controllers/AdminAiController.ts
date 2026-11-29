import { $inject } from "alepha";
import { $secure } from "alepha/security";
import { $action } from "alepha/server";

import { aiUsageQuerySchema } from "../schemas/aiUsageQuerySchema.ts";
import { aiUsageSchema } from "../schemas/aiUsageSchema.ts";
import { AiUsageService } from "../services/AiUsageService.ts";

/**
 * The assistant seen from the back office: who spent what, over a month.
 *
 * Behind `admin:ai:read`, which an app grants its administrators; the admin
 * kit's AI usage page reads it, and hides itself when the app does not
 * register `alepha/api/ai`.
 */
export class AdminAiController {
  protected readonly url = "/admin/ai";
  protected readonly group = "admin:ai";
  protected readonly usageService = $inject(AiUsageService);

  /**
   * GET /admin/ai/usage - tokens per user, per model and per day over one
   * month, with the estimated spend where the `api.ai` parameter prices the
   * model.
   */
  public readonly getAiUsage = $action({
    method: "GET",
    path: `${this.url}/usage`,
    group: this.group,
    use: [$secure({ permissions: ["admin:ai:read"] })],
    description:
      "Get the AI usage of one month: tokens and estimated spend per user, per model and per day",
    schema: {
      query: aiUsageQuerySchema,
      response: aiUsageSchema,
    },
    handler: ({ query }) => this.usageService.usage(query.month),
  });
}
