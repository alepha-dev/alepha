import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

import { chatMessages } from "./chatMessages.ts";
import { chatRooms } from "./chatRooms.ts";

/**
 * The once-only guard of a card's answer (#E249): one row per answered
 * input card, unique on `(messageId, cardIndex)`. Its insert is what lets
 * one click win, across tabs and replicas, before the answer is written on
 * `chat_messages.cards[cardIndex].answer`, which a reader reads.
 */
export const chatCardAnswers = $entity({
  name: "chat_card_answers",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    messageId: db.ref(z.uuid(), () => chatMessages.cols.id, {
      onDelete: "cascade",
    }),
    roomId: db.ref(z.uuid(), () => chatRooms.cols.id, {
      onDelete: "cascade",
    }),
    cardIndex: z.integer().min(0),
    userId: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
  }),
  indexes: [{ columns: ["messageId", "cardIndex"], unique: true }],
});

export type ChatCardAnswer = Infer<typeof chatCardAnswers.schema>;
