import type { I18n, PinnedPromptItem } from "@lore/core/web";
import type { I18nProvider } from "alepha/react/i18n";

import type { EpicResource } from "../../../../../api/schemas/epicResourceSchema.ts";
import { epicBlockedBy } from "../epics/epicStatus.ts";

/**
 * An epic as a pinned prompt's item (#Q5411): its number, its status, and
 * when its `dependsOn` predecessor is not completed, `work-epic` marked
 * blocked with the blocking epic's reason so neither the Epics list row
 * menu nor the Epic detail page's robot button lets a member start
 * `work-epic` on a blocked epic, while `review-epic` stays available.
 */
export const epicPromptItem = (
  epic: Pick<
    EpicResource,
    "number" | "status" | "dependsOnNumber" | "dependsOnStatus"
  >,
  tr: I18nProvider<I18n, "en">["tr"],
): PinnedPromptItem => {
  const blockedBy = epicBlockedBy(epic);
  return {
    type: "epic",
    value: String(epic.number),
    status: epic.status,
    ...(blockedBy !== undefined
      ? {
          blockedPrompts: {
            "work-epic": tr("epic.start.blocked", {
              args: [String(blockedBy)],
            }),
          },
        }
      : {}),
  };
};
