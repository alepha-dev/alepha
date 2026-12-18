import {
  type WikiLinkPreviewProps,
  WikiLinkPreviewState,
} from "@lore/core/web";
import { useClient, useQuery } from "alepha/react";

import type { FolioController } from "../../../../api/controllers/FolioController.ts";
import type { FolioResource } from "../../../../api/schemas/folioResourceSchema.ts";

/**
 * A folio's hover card: its title, its summary for agents when it has one,
 * and the first lines of its body with the markdown stripped. A protected
 * folio shows no body.
 *
 * Read through `useQuery` keyed on the reference (#E59, #Q2331), with the
 * five-minute `staleTime` `useElementLinks` gives the same references: a
 * second hover of the same link inside it sends nothing. Quiet on failure:
 * the card says the preview is unavailable, which is the whole of what a
 * reader needs from a hover.
 */
export type FolioReferencePreviewProps = WikiLinkPreviewProps;

const FolioReferencePreview = (props: FolioReferencePreviewProps) => {
  const folioApi = useClient<FolioController>();
  const { projectId, id } = props;
  const shortId = Number(id);

  // Shares the `["folio", projectId, shortId]` key and rich query params with
  // `KnowledgeRouter.projectFoliosFolio` (#Q4966): hovering a link warms the
  // full folio so clicking through costs zero extra requests, and hovering a
  // link to an already-visited folio reuses the cached copy.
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
  if (!folio) return <WikiLinkPreviewState loading={query.loading} />;

  const body = folio.protected ? "" : stripMarkdown(folio.content ?? "");
  const bodyPreview = body.split("\n").slice(0, 10).join("\n").slice(0, 600);
  const summary = folio.summary || undefined;

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm font-semibold">{folio.title}</span>
      {summary && (
        <span className="text-muted-foreground text-xs italic">{summary}</span>
      )}
      {bodyPreview && (
        <pre className="text-muted-foreground max-h-32 overflow-hidden text-xs leading-relaxed whitespace-pre-wrap">
          {bodyPreview}
        </pre>
      )}
    </div>
  );
};

export default FolioReferencePreview;

/**
 * Markdown down to prose, for a preview that is a few lines of plain text.
 */
const stripMarkdown = (raw: string): string =>
  raw
    .replace(/```[\s\S]*?```/g, "")
    .replace(/`[^`]*`/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_~]/g, "")
    .trim();
