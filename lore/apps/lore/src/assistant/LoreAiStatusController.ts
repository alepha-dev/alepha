import { LorePermissions } from "@lore/core/api";
import { $inject, z } from "alepha";
import { AiChatService } from "alepha/api/ai";
import { $secure, SecurityProvider } from "alepha/security";
import { $action } from "alepha/server";

import { LoreAiAssistant } from "./LoreAiAssistant.ts";
import { LoreAiSwitch } from "./LoreAiSwitch.ts";

/**
 * Whether the assistant answers on this copy, for the web: the header button
 * shows only when it does (#Q3207, #Q3211). It also says which model answers,
 * the `api.ai` parameter's when one is saved (#Q4383); the panel no longer
 * shows it (#Q4562), the CLI and a script still may.
 *
 * And whether THIS caller may chat (#Q4783): `allowed: false` with
 * `reason: "role"` for a caller without `ai:chat` (a guest). The web keeps
 * the button, off, with a tooltip saying why. Whether the page has a
 * project is the web's to know: a turn outside one is refused for everyone.
 */
export class LoreAiStatusController {
  protected readonly assistantSwitch = $inject(LoreAiSwitch);
  protected readonly assistant = $inject(LoreAiAssistant);
  protected readonly chat = $inject(AiChatService);
  protected readonly security = $inject(SecurityProvider);

  public readonly aiAssistantStatus = $action({
    method: "GET",
    path: "/assistant/status",
    group: "ai",
    description: "Whether the in-app assistant is enabled on this instance",
    use: [$secure()],
    schema: {
      response: z.object({
        enabled: z.boolean(),
        model: z.text().optional(),
        /**
         * Whether the caller may talk to the assistant (#Q4783). False
         * whenever `enabled` is.
         */
        allowed: z.boolean(),
        /**
         * Why `allowed` is false while `enabled` is true: `role`, the caller
         * lacks `ai:chat` (a guest).
         */
        reason: z.enum(["role"]).optional(),
      }),
    },
    handler: async ({ user }) => {
      if (!this.assistantSwitch.enabled) {
        return { enabled: false, allowed: false };
      }
      // The model a turn runs on (#Q4383): the one an operator saved in
      // `api.ai`, else the assistant's own.
      const model = (await this.chat.savedModel()) ?? this.assistant.model;
      const allowed = this.security.checkUserPermission(
        user,
        LorePermissions.AI_CHAT,
      ).isAuthorized;
      return {
        enabled: true,
        ...(model ? { model } : {}),
        allowed,
        ...(allowed ? {} : { reason: "role" as const }),
      };
    },
  });
}
