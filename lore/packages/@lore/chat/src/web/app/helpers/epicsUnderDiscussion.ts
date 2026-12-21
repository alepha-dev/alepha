import type { ChatMessageResource } from "../../../api/schemas/chatMessageResourceSchema.ts";

/**
 * The epics a chat room's last bot answer names (#Q5880), by number, at most
 * three: the conversation is about them, and the review tray above the
 * composer asks their open review questions. Read from the answer's parsed
 * references (`E12`) and from its text (`#E12`). `messages` is oldest
 * first.
 */
export const epicsUnderDiscussion = (
  messages: ReadonlyArray<ChatMessageResource>,
): number[] => {
  const answer = messages.findLast(
    (message) =>
      Boolean(message.agent || message.agentId) && !message.deletedAt,
  );
  if (!answer) return [];
  const numbers = new Set<number>();
  for (const reference of answer.references) {
    const match = /^E(\d+)$/.exec(reference);
    if (match) numbers.add(Number(match[1]));
  }
  for (const match of answer.body.matchAll(/(?:^|[^\w#])#E(\d+)\b/g)) {
    numbers.add(Number(match[1]));
  }
  return [...numbers].slice(0, 3);
};
