import type { CommentSource } from "@lore/core/schemas";
import { $hook, $inject, Alepha } from "alepha";
import { OAuthClientService } from "alepha/api/oauth";
import { $logger } from "alepha/logger";
import type { McpContext } from "alepha/mcp";
import { currentUserAtom } from "alepha/security";

/**
 * What wrote the folio in the current request, when a person did not type it
 * in the page (#Q5960).
 *
 * Over MCP and in the CLI the member IS the agent's owner, so `byUserId`
 * cannot tell the two apart: an agent's hour of edits used to fold into the
 * owner's own revision, under the owner's name.
 *
 * A tool call is told by its hook, not by the credential: a connected app and
 * the CLI both carry an OAuth token. Anything else with a machine credential
 * came through the API, which is what the CLI is.
 */
export class FolioWriteSource {
  /**
   * ALS key of the request's tool call.
   */
  static readonly KEY = "lore.folio.toolCall";

  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();

  protected readonly onToolCall = $hook({
    on: "mcp:tool:call:begin",
    handler: ({ context }) => {
      this.alepha.context.set(FolioWriteSource.KEY, {
        client: this.nameOf(context),
      });
    },
  });

  /**
   * How the write came in, without the client's name, which may cost a read.
   */
  public kind(): "mcp" | "cli" | undefined {
    if (this.toolCall()) return "mcp";
    return this.alepha.store.get(currentUserAtom)?.credential
      ? "cli"
      : undefined;
  }

  public async current(): Promise<CommentSource | undefined> {
    const kind = this.kind();
    if (!kind) return undefined;
    const client = this.toolCall()?.client ?? (await this.clientName());
    return client ? { kind, client } : { kind };
  }

  /**
   * Whether two writes came from the same place, so one may fold into the
   * other's revision.
   */
  public same(
    a: CommentSource | null | undefined,
    b: CommentSource | null | undefined,
  ): boolean {
    return a?.kind === b?.kind && a?.client === b?.client;
  }

  protected toolCall(): { client?: string } | undefined {
    return this.alepha.context.get<{ client?: string }>(FolioWriteSource.KEY);
  }

  protected nameOf(context: McpContext | undefined): string | undefined {
    const info = context?.clientInfo;
    return this.clean(info?.title ?? info?.name);
  }

  /**
   * The connected app's registered name. An API key names no client.
   */
  protected async clientName(): Promise<string | undefined> {
    const credential = this.alepha.store.get(currentUserAtom)?.credential;
    if (credential?.type !== "oauth" || !this.alepha.has(OAuthClientService)) {
      return undefined;
    }
    try {
      const client = await this.alepha
        .inject(OAuthClientService)
        .findByClientId(credential.clientId);
      return this.clean(client?.clientName);
    } catch (error) {
      this.log.warn("The client of a folio write was not found", { error });
      return undefined;
    }
  }

  protected clean(name: string | undefined): string | undefined {
    return name?.trim().slice(0, 64) || undefined;
  }
}
