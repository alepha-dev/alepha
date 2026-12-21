import { currentProjectAtom, formatAttachmentBytes } from "@lore/core/web";
import { DateTimeProvider } from "alepha/datetime";
import { useInject, useStore } from "alepha/react";
import { useAuth } from "alepha/react/auth";
import { useI18n } from "alepha/react/i18n";
import type { ReactElement, ReactNode } from "react";

import type { FolioResource } from "../../../../../../api/schemas/folioResourceSchema.ts";

export interface FolioInfoTabProps {
  folio: FolioResource;
}

/**
 * What a file folio is (#Q5962): its type, size and path, and who added it.
 */
const FolioInfoTab = (props: FolioInfoTabProps): ReactElement | null => {
  const { tr } = useI18n();
  const dateTime = useInject(DateTimeProvider);
  const auth = useAuth();
  const [project] = useStore(currentProjectAtom);
  const { folio } = props;
  const file = folio.metadata?.file;
  if (!file) return null;

  const added = dateTime.of(folio.createdAt);
  const by = file.addedBy;
  const who =
    by === undefined
      ? undefined
      : by.userId === auth.user?.id
        ? tr("folios.writer.you")
        : by.name;
  const path = [
    project?.slug,
    ...(folio.metadata?.path ?? []).map((segment) => segment.name),
    folio.title,
  ]
    .filter(Boolean)
    .join("/");

  const rows: { label: string; value: ReactNode }[] = [
    { label: tr("folios.file.type"), value: file.mimeType },
    { label: tr("folios.file.size"), value: formatAttachmentBytes(file.size) },
    { label: tr("folios.file.path"), value: path },
    {
      label: tr("folios.file.added"),
      value: (
        <time dateTime={folio.createdAt} title={added.format("lll")}>
          {[who, added.format("ll")].filter(Boolean).join(", ")}
        </time>
      ),
    },
  ];

  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 px-[19px] py-3 text-[13px]">
      {rows.map((row) => (
        <div key={row.label} className="contents">
          <dt className="text-muted-foreground">{row.label}</dt>
          <dd className="break-words">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
};

export default FolioInfoTab;
