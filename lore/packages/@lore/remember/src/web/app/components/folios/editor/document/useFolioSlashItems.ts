import type { SlashMenuItem } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { useMemo } from "react";

/**
 * The `/` menu of a folio's text (#Q5965). The two references open the
 * folio picker on `#F`, so the author picks one by its name.
 */
export const useFolioSlashItems = (): SlashMenuItem[] => {
  const { tr } = useI18n();
  return useMemo(
    () => [
      { label: tr("folios.slash.heading"), hint: "##", insert: "## " },
      { label: tr("folios.slash.list"), hint: "-", insert: "- " },
      {
        label: tr("folios.slash.code"),
        hint: "```",
        insert: "```\n\n```",
        cursor: 4,
      },
      {
        label: tr("folios.slash.link"),
        hint: "[[",
        insert: "[[#F",
        complete: true,
      },
      {
        label: tr("folios.slash.embed"),
        hint: "![[",
        insert: "![[#F",
        complete: true,
      },
      { label: tr("folios.slash.divider"), hint: "---", insert: "---\n" },
    ],
    [tr],
  );
};
