import {
  type WikiLinkPreviewProps,
  formatReference,
  WikiLinkPreviewState,
} from "@lore/core/web";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import { currentReleasesAtom } from "../../../atoms/currentReleasesAtom.ts";

/**
 * A release's hover card: its reference, title, tag and whether it has
 * shipped. A release link carries its TAG, which is what the route takes, so
 * the preview is a lookup by tag in the project layout's atom, never a fetch.
 */
export type ReleaseReferencePreviewProps = WikiLinkPreviewProps;

const ReleaseReferencePreview = (props: ReleaseReferencePreviewProps) => {
  const { tr } = useI18n();
  const [releases] = useStore(currentReleasesAtom);
  const release = (releases ?? []).find((r) => r.tag === props.id);

  if (!release) return <WikiLinkPreviewState loading={false} />;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline gap-2">
        <span className="text-muted-foreground font-mono text-xs">
          {formatReference("release", release.number)}
        </span>
        <span className="text-sm font-semibold">{release.title}</span>
      </div>
      <div className="text-muted-foreground flex flex-wrap gap-2 text-xs">
        {release.tag && <span>{release.tag}</span>}
        <span>
          {release.tag ? "· " : ""}
          {tr(
            release.releasedAt != null
              ? "folios.wikilink.release.released"
              : release.draftAt != null
                ? "folios.wikilink.release.draft"
                : "folios.wikilink.release.open",
          )}
        </span>
      </div>
    </div>
  );
};

export default ReleaseReferencePreview;
