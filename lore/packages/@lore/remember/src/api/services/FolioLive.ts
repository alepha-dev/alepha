import { MemberFeed, ProjectAudience } from "@lore/core/api";
import { $inject, Alepha } from "alepha";
import { $logger } from "alepha/logger";
import { DatabaseProvider } from "alepha/orm";
import { currentUserAtom } from "alepha/security";

import {
  FOLIO_CHANGED,
  type FolioChangedFrame,
} from "../schemas/folioChangedFrame.ts";
import { FolioWriteSource } from "./FolioWriteSource.ts";

/**
 * Tells the open pages that a folio changed (#Q5959), so a folio an agent
 * updates is read again by the page showing it.
 *
 * Sent to every member whose rank reads folios, by whoever writes one: the
 * web, MCP and the CLI all end in the services that call this.
 *
 * Best effort: the write is already in the database, and a page that missed
 * the frame reads again on reconnect. Inside a transaction it waits for the
 * commit, or the page would read the folio before the write is visible.
 */
export class FolioLive {
  protected readonly alepha = $inject(Alepha);
  protected readonly database = $inject(DatabaseProvider);
  protected readonly feed = $inject(MemberFeed);
  protected readonly audience = $inject(ProjectAudience);
  protected readonly source = $inject(FolioWriteSource);
  protected readonly log = $logger();

  /**
   * The members a frame of this project goes to, or none when they cannot
   * be read. Public for a write that reads them beside its own last steps
   * and hands them to {@link changed}, so the frame costs no round trip more.
   */
  public async readersOf(projectId: number): Promise<string[]> {
    try {
      return await this.audience.holders(projectId, "folio:read");
    } catch (error) {
      this.log.warn("The readers of a folio change were not found", {
        projectId,
        error,
      });
      return [];
    }
  }

  public async changed(
    change: Omit<FolioChangedFrame, "userId" | "machine">,
    readers?: string[],
  ): Promise<void> {
    const data: FolioChangedFrame = {
      ...change,
      userId: this.alepha.store.get(currentUserAtom)?.id,
      ...(this.source.kind() ? { machine: true } : {}),
    };
    await this.database.afterCommit(async () => {
      await this.feed.emit(
        readers ?? (await this.readersOf(change.projectId)),
        { kind: FOLIO_CHANGED, data: { ...data } },
      );
    });
  }
}
