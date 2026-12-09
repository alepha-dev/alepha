import { type Infer, z } from "alepha";

/**
 * What a project export can hold (#E198): its quests, its epics, its folios.
 * Each kind is written by the module that owns it, through
 * `ExportSourceRegistry`.
 */
export const exportKindSchema = z.enum(["quests", "epics", "folios"]);

export type ExportKind = Infer<typeof exportKindSchema>;
