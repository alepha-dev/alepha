import { formatReference } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { useCallback } from "react";

/**
 * A release as a picker offers it: its tag, and "(draft)" after a draft one's
 * (#Q6382). A draft release takes only drafts, so a reader picking where work
 * goes has to see which ones those are; every picker reads the label here, so
 * none of them leaves it out.
 */
export const useReleaseLabel = (): ((release: LabelledRelease) => string) => {
  const { tr } = useI18n();
  return useCallback(
    (release) => {
      const name =
        release.tag ??
        (release.title ||
          (release.number != null
            ? formatReference("release", release.number)
            : ""));
      return release.draftAt
        ? tr("release.option.draft", { args: [name] })
        : name;
    },
    [tr],
  );
};

/**
 * What the label reads: a whole release, or the few fields another module
 * holds of one.
 */
export interface LabelledRelease {
  tag?: string;
  title?: string;
  number?: number;
  draftAt?: string;
}
