import type { PinnedPromptItem } from "@lore/core/web";
import type { I18nProvider } from "alepha/react/i18n";

import type { ReleaseResource } from "../../../../../api/schemas/releaseResourceSchema.ts";
import { releaseBuckets } from "../releases/releaseBuckets.ts";

/**
 * A release as a pinned prompt's item (#Q6101): its tag, `draft`,
 * `open` or `published`, and, while an open one is empty or has unfinished quests, why
 * no prompt taking it can run. Nothing for a release with no tag, which
 * nothing can name.
 */
export const releasePromptItem = (
  release: Pick<ReleaseResource, "tag" | "releasedAt" | "draftAt" | "progress">,
  tr: I18nProvider["tr"],
): PinnedPromptItem | undefined => {
  if (!release.tag) return undefined;
  if (release.releasedAt) {
    return { type: "release", value: release.tag, status: "published" };
  }
  const { total, remaining } = releaseBuckets(release.progress);
  const blocked =
    total === 0
      ? tr("release.prompt.empty")
      : remaining === 1
        ? tr("release.prompt.left.one")
        : remaining > 1
          ? tr("release.prompt.left.many", { args: [String(remaining)] })
          : undefined;
  return {
    type: "release",
    value: release.tag,
    status: release.draftAt ? "draft" : "open",
    ...(blocked ? { blocked } : {}),
  };
};
