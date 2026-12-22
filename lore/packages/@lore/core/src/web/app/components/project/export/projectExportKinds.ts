/**
 * What the Settings export offers (#E198, #Q4889): each kind with the
 * capability that must be on and the permission the reader's rank must hold
 * to read it (quests and epics are Plan's, folios Remember's). A kind has
 * one format, which its label does not say (#Q6128).
 */
export const PROJECT_EXPORT_KINDS = [
  {
    kind: "quests",
    permission: "quest:read",
    capability: "plan",
    label: "project.settings.data.export.kind.quests",
  },
  {
    kind: "epics",
    permission: "epic:read",
    capability: "plan",
    label: "project.settings.data.export.kind.epics",
  },
  {
    kind: "folios",
    permission: "folio:read",
    capability: "remember",
    label: "project.settings.data.export.kind.folios",
  },
] as const;

export type ProjectExportKindOption = (typeof PROJECT_EXPORT_KINDS)[number];
