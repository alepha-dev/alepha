import { JobKeyService } from "@lore/core/api";
import { ChatToolPolicy } from "@lore/core/schemas";
import { $hook, $inject, Alepha } from "alepha";
import { $logger } from "alepha/logger";
import { $repository, DbConflictError } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";

import { chatMessages } from "../entities/chatMessages.ts";
import { chatSessions } from "../entities/chatSessions.ts";
import { chatTurnCalls } from "../entities/chatTurnCalls.ts";

/**
 * The Lore MCP calls a chat turn made (#E249), kept under the answer the
 * turn writes: what a card's `{ tool }` source must name.
 *
 * The arguments hash is taken when the call begins, after every check of
 * `JobKeyService` (a refused call, or a delete held for the member's
 * confirmation, stops there and is never counted), and the call is written
 * when it ends well. Lore sees only its own tools: a bot's shell or file
 * reads never reach it, which is what `{ unverified }` is for.
 */
export class ChatTurnCalls {
  protected static readonly CONTEXT_KEY = "lore.chat.turnCall";

  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();
  protected readonly jobKeys = $inject(JobKeyService);
  protected readonly sessions = $repository(chatSessions);
  protected readonly messages = $repository(chatMessages);
  protected readonly calls = $repository(chatTurnCalls);

  protected readonly onBegin = $hook({
    on: "mcp:tool:call:begin",
    after: [JobKeyService],
    handler: ({ name, args }) => {
      this.alepha.context.set(ChatTurnCalls.CONTEXT_KEY, {
        tool: name,
        argumentsHash: JobKeyService.argumentsHash(args ?? {}),
      });
    },
  });

  protected readonly onEnd = $hook({
    on: "mcp:tool:call:end",
    handler: async ({ name, outcome, context }) => {
      const call = this.alepha.context.get<{
        tool: string;
        argumentsHash: string;
      }>(ChatTurnCalls.CONTEXT_KEY);
      this.alepha.context.set(ChatTurnCalls.CONTEXT_KEY, undefined);
      if (outcome !== "ok" || !call || call.tool !== name) return;
      if (name === ChatToolPolicy.CARD_TOOL) return;
      const request = this.alepha.store.get("alepha.http.request") as
        | { user?: UserAccountToken }
        | undefined;
      const key = await this.jobKeys.scopeOf(
        request?.user ?? (context?.data as UserAccountToken | undefined),
      );
      if (!key?.chatSessionId) return;
      try {
        await this.record(key.chatSessionId, call);
      } catch (error) {
        // A lost record only makes a later card's source refused, with
        // the reason: never fail the call that already ran.
        this.log.warn("A chat turn's call could not be recorded", {
          sessionId: key.chatSessionId,
          tool: name,
          error,
        });
      }
    },
  });

  /**
   * The tools the turn writing `answerId` called.
   */
  public async of(answerId: string): Promise<Set<string>> {
    const rows = await this.calls.findMany({
      where: { answerId: { eq: answerId } },
      columns: ["tool"],
    });
    return new Set(rows.map((it) => it.tool));
  }

  protected async record(
    sessionId: string,
    call: { tool: string; argumentsHash: string },
  ): Promise<void> {
    const session = await this.sessions.findOne({
      where: { sessionId: { eq: sessionId } },
    });
    if (!session?.activeAnswerId) return;
    try {
      await this.calls.create({
        answerId: session.activeAnswerId,
        roomId: session.roomId,
        tool: call.tool,
        argumentsHash: call.argumentsHash,
      });
    } catch (error) {
      // The same call again: already counted.
      if (!(error instanceof DbConflictError)) throw error;
    }
  }
}
