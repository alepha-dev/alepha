import {
  InspectorSection,
  LoreViewer,
  type ReferencePanelProps,
  WikiLinkPreviewState,
} from "@lore/core/web";
import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { FolioController } from "../../../../api/controllers/FolioController.ts";
import type { FolioResource } from "../../../../api/schemas/folioResourceSchema.ts";

export type FolioReferencePanelProps = ReferencePanelProps;

/**
 * Read-only folio view docked inside the Chat or Agents inspector pane
 * (#Q5583): shares the `["folio", projectId, shortId]` query cache with
 * `FolioReferencePreview` and the folio route loader, rendering title,
 * optional summary, and markdown body on the page background.
 */
const FolioReferencePanel = (props: FolioReferencePanelProps) => {
  const { tr } = useI18n();
  const folioApi = useClient<FolioController>();
  const { projectId, projectSlug, id } = props;
  const shortId = Number(id);

  const query = useQuery<FolioResource>(
    {
      key: ["folio", projectId, shortId],
      staleTime: [5, "minutes"],
      handler: async () =>
        (await folioApi.getByShortId({
          params: { projectId, shortId },
          query: {
            withLinks: true,
            withPath: true,
            withAttachments: true,
          },
        })) as FolioResource,
      onError: () => {},
    },
    [folioApi, projectId, shortId],
  );

  const folio = query.data;
  if (!folio) {
    return (
      <div className="px-[19px]">
        <WikiLinkPreviewState loading={query.loading} />
      </div>
    );
  }

  return (
    <div
      data-testid="folio-reference-panel"
      className="flex flex-col gap-3 text-[13px]"
    >
      <div className="flex flex-col gap-1 px-[19px]">
        <h3 className="text-foreground text-sm leading-snug font-semibold">
          {folio.title}
        </h3>
        {folio.summary && (
          <p className="text-muted-foreground text-xs">{folio.summary}</p>
        )}
      </div>

      <InspectorSection title={tr("reference.panel.content")} separator>
        {folio.protected ? (
          <p className="text-muted-foreground flex min-h-[30px] items-center text-[13px] italic">
            {tr("reference.panel.protected")}
          </p>
        ) : folio.content ? (
          <LoreViewer
            element={{
              kind: "folio",
              projectId,
              projectSlug,
              id: folio.id,
            }}
            content={folio.content}
            onReferenceClick={props.onOpenReference}
            className="text-[13px] leading-relaxed [&_p]:my-1.5 [&>:first-child]:mt-0 [&>:last-child]:mb-0"
          />
        ) : (
          <p className="text-muted-foreground flex min-h-[30px] items-center text-[13px]">
            {tr("reference.panel.emptyContent")}
          </p>
        )}
      </InspectorSection>
    </div>
  );
};

export default FolioReferencePanel;
