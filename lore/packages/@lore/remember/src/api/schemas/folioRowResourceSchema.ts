import { type BotSignature, signedBotSchema } from "@lore/core/schemas";
import { type Infer, z } from "alepha";

import { folioCellValueSchema } from "./folioCellValueSchema.ts";

/**
 * One row of a table folio, as the API answers it: its cells keyed by
 * column id, each read leniently (a value that no longer fits its column is
 * `null`). Every column of the table has a key.
 */
export const folioRowResourceSchema = z.object({
  id: z.uuid(),
  number: z.integer(),
  position: z.number(),
  version: z.integer(),
  cells: z.record(z.text(), folioCellValueSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
  updatedByUserId: z.uuid().optional(),
  /**
   * The bot that made the last change for that user (#E251).
   */
  updatedByBot: signedBotSchema.optional(),
});

export type FolioRowResource = Infer<typeof folioRowResourceSchema>;

/**
 * A row as the services hold it, its signature still stored: the controller
 * resolves it for the reader (`FolioTableController.answered`).
 */
export type FolioTableRow = Omit<FolioRowResource, "updatedByBot"> & {
  updatedByBot?: BotSignature;
};
