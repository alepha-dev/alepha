import type { ChatReplyDraft } from "../components/ChatComposer.tsx";

/**
 * Whether a room message starts a bot: it names one, as the server's
 * `ChatMentionParser` reads a name, or it is a reply that pings one.
 */
export const reachesBot = (
  body: string,
  bots: ReadonlyArray<{ handle: string }>,
  reply?: Pick<ChatReplyDraft, "message" | "ping">,
): boolean => {
  if (reply?.ping && (reply.message.agent || reply.message.agentId)) {
    return true;
  }
  const named = new Set(
    [...body.matchAll(/(^|[^\w@])@([\w.-]+)/g)].map((match) =>
      match[2]!.replace(/[.-]+$/, "").toLowerCase(),
    ),
  );
  return bots.some((bot) => named.has(bot.handle.toLowerCase()));
};
