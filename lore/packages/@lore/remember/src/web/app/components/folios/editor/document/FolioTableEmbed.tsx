import { formatReference } from "@lore/core/web";
import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { Check } from "lucide-react";
import type { ReactElement } from "react";

import type { FolioTableController } from "../../../../../../api/controllers/FolioTableController.ts";
import type { FolioTreeEntry } from "../../../../../../api/schemas/folioTreeEntrySchema.ts";
import FolioIcon from "../../FolioIcon.tsx";
import { folioIconKind } from "../../folioIconKind.ts";
import { useCoalescedRead } from "../../useCoalescedRead.ts";
import { useFolioChanged } from "../../useFolioChanged.ts";
import { folioCellText } from "../table/folioTableModel.ts";

export interface FolioTableEmbedProps {
  projectId: number;
  projectSlug: string;
  folio: FolioTreeEntry;
}

/**
 * How many rows an embed shows: enough to read a decision table, and the
 * title opens the rest.
 */
const ROWS = 10;

/**
 * A table folio's first rows inside a text, where it writes `![[#F31]]`
 * (#Q5965). Read-only: its title opens the table.
 */
const FolioTableEmbed = (props: FolioTableEmbedProps): ReactElement => {
  const { tr, lang } = useI18n();
  const router = useRouter();
  const api = useClient<FolioTableController>();
  const { folio } = props;

  const query = useQuery(
    {
      key: ["folio-table-embed", folio.id],
      handler: () =>
        api.getFolioTable({
          params: { id: folio.id },
          query: { limit: ROWS },
        }),
    },
    [api, folio.id],
  );
  const reread = useCoalescedRead(() => void query.refetch());
  useFolioChanged(props.projectId, (frame) => {
    if (!frame || frame.folioId === folio.id) reread();
  });

  const table = query.data;
  const href = router.path("projectFoliosFolio", {
    params: { projectSlug: props.projectSlug, shortId: folio.shortId },
  });
  const more = table ? table.rowCount - table.rows.length : 0;

  return (
    <div
      data-slot="folio-embed"
      className="border-border bg-card my-2 overflow-hidden rounded-lg border text-sm leading-normal"
    >
      <a
        href={href}
        className="border-border hover:bg-hover-weak flex h-9 items-center gap-2 border-b px-3"
      >
        <FolioIcon kind={folioIconKind(folio)} />
        <span className="truncate font-medium">{folio.title}</span>
        <span className="text-muted-foreground font-mono text-xs">
          {formatReference("folio", folio.shortId)}
        </span>
      </a>
      {table && (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <thead>
              <tr>
                {table.columns.map((column) => (
                  <th
                    key={column.id}
                    scope="col"
                    className="text-muted-foreground px-3 py-1.5 text-start text-xs font-medium whitespace-nowrap"
                  >
                    {column.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row) => (
                <tr key={row.number} className="border-border border-t">
                  {table.columns.map((column) => (
                    <td key={column.id} className="px-3 py-1.5 align-top">
                      {column.type === "checkbox" && row.cells[column.id] ? (
                        <Check className="size-3.5" />
                      ) : (
                        folioCellText(column, row.cells[column.id], lang)
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {more > 0 && (
        <a
          href={href}
          className="border-border text-muted-foreground hover:bg-hover-weak block border-t px-3 py-1.5 text-xs"
        >
          {tr("folios.embed.more", { args: [String(more)] })}
        </a>
      )}
    </div>
  );
};

export default FolioTableEmbed;
