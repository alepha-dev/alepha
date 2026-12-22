import type { FolioType } from "../../../../../../api/schemas/folioTypeSchema.ts";
import type { FolioInspectorTab } from "./FolioInspector.tsx";

const LABELS: Record<FolioInspectorTab, string> = {
  outline: "folios.editor.inspector.outline",
  info: "folios.editor.inspector.info",
  history: "folios.editor.inspector.history",
  links: "folios.editor.inspector.links",
};

/**
 * The inspector's tabs for a folio. The first one says what it is made of: a
 * text's headings, a file's facts. A table has neither (#E144) and opens on
 * History.
 */
export const folioInspectorTabs = (
  type: FolioType = "text",
): { id: FolioInspectorTab; labelKey: string }[] => {
  const first: FolioInspectorTab[] =
    type === "text" ? ["outline"] : type === "file" ? ["info"] : [];
  return [...first, "history" as const, "links" as const].map((id) => ({
    id,
    labelKey: LABELS[id],
  }));
};
