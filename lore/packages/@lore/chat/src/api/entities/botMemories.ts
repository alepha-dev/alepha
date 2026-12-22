import { projects } from "@lore/core/schemas";
import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

/**
 * The folio a built-in bot remembers in (#Q5993), one per bot and project. A
 * project bot's is on its own row (`bots.memoryFolioId`); a built-in has a
 * `bots` row only while the project overrides it, and "Reset to defaults"
 * deletes that row, so its memory lives here and marks nothing customized.
 *
 * Folios are Remember's: no foreign key, and a folio deleted since reads as
 * no memory until the bot's next write starts another.
 */
export const botMemories = $entity({
  name: "bot_memories",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    /**
     * The built-in's handle, as `BuiltinBotRegistry` registers it.
     */
    handle: z.text({ maxLength: 32 }),
    folioId: z.uuid(),
  }),
  indexes: [{ columns: ["projectId", "handle"], unique: true }],
});

export type BotMemory = Infer<typeof botMemories.schema>;
