import { type Infer, z } from "alepha";

/**
 * What narrows a project export (#E198). Every filter is optional, and an
 * absent one keeps everything.
 *
 * - `epic`: one epic by its number. The quests filed under it, the epic
 *   itself, and the folios it files.
 * - `status`, `area`, `tag`: quests only, as the quest list reads them.
 *   A status is one of a quest's six, so a typo is refused rather than
 *   matching nothing.
 * - `since`: anything updated at or after this instant, whatever its kind.
 * - `quests`: these quests by number, and nothing else of that kind (the
 *   quest list's selection).
 * - `folios`: these folios by number, and nothing else of that kind. One
 *   folio alone, with no attachment, is served as its own file, not a zip.
 */
export const exportFiltersSchema = z.object({
  epic: z.integer().min(1).optional(),
  status: z
    .array(
      z.enum([
        "draft",
        "todo",
        "in_progress",
        "on_hold",
        "review",
        "landing",
        "completed",
        "shelved",
      ]),
    )
    .max(10)
    .optional(),
  area: z.array(z.text()).max(50).optional(),
  tag: z.text().optional(),
  since: z.datetime().optional(),
  quests: z.array(z.integer().min(1)).max(1000).optional(),
  folios: z.array(z.integer().min(1)).max(1000).optional(),
});

export type ExportFilters = Infer<typeof exportFiltersSchema>;
