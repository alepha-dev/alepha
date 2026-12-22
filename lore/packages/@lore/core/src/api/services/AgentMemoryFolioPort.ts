import { AlephaError } from "alepha";
import type { UserAccountToken } from "alepha/security";

/**
 * A bot's memory folio as it reads now. `version` is the folio's, one more at
 * each save: what a rewrite is checked against (#Q5993).
 */
export interface AgentMemoryFolio {
  shortId: number;
  content: string;
  version: number;
}

/**
 * Storage contract `@lore/remember` fills so `@lore/chat` can read, create and
 * rewrite a bot's memory folio without importing `@lore/remember`
 * (#E202, #Q4897).
 */
export interface AgentMemoryFolioStore {
  /**
   * Reads a live, non-protected text folio, or `undefined` when missing,
   * deleted, protected, or not a text folio.
   */
  readText(
    projectId: number,
    folioId: string,
  ): Promise<AgentMemoryFolio | undefined>;

  /**
   * Creates a new empty text folio inside `directory` (creating the root
   * directory when missing) as `user` (enforcing `folio:write` and Remember
   * capability) and returns its folio id.
   */
  createInDirectory(input: {
    projectId: number;
    directory: string;
    title: string;
    summary: string;
    user: UserAccountToken;
  }): Promise<string>;

  /**
   * Replaces a text folio's content through `FolioController.update` as `user`
   * so folio gates, revision history and search indexing stay intact. A
   * folio no longer at `expectedVersion` is a `ConflictError`.
   */
  updateText(input: {
    projectId: number;
    folioId: string;
    content: string;
    expectedVersion?: number;
    user: UserAccountToken;
  }): Promise<{ id: string; shortId: number; version: number }>;

  /**
   * Returns `{ [folioId]: shortId }` for live folios in `projectId`, or `{}`
   * when Remember capability is off.
   */
  shortIds(
    projectId: number,
    folioIds: string[],
  ): Promise<Record<string, number>>;
}

/**
 * Core port connecting `@lore/chat` agent memory to `@lore/remember` folios
 * without a direct package dependency (#Q4897).
 */
export class AgentMemoryFolioPort {
  protected store?: AgentMemoryFolioStore;

  public register(store: AgentMemoryFolioStore): void {
    if (this.store) {
      throw new AlephaError(
        "An agent memory folio store is already registered",
      );
    }
    this.store = store;
  }

  public get available(): boolean {
    return this.store !== undefined;
  }

  public async readText(
    projectId: number,
    folioId: string,
  ): Promise<AgentMemoryFolio | undefined> {
    return this.store?.readText(projectId, folioId);
  }

  public async createInDirectory(input: {
    projectId: number;
    directory: string;
    title: string;
    summary: string;
    user: UserAccountToken;
  }): Promise<string | undefined> {
    return this.store?.createInDirectory(input);
  }

  public async updateText(input: {
    projectId: number;
    folioId: string;
    content: string;
    expectedVersion?: number;
    user: UserAccountToken;
  }): Promise<{ id: string; shortId: number; version: number }> {
    if (!this.store) {
      throw new AlephaError(
        "No agent memory folio store is registered: Remember owns folios",
      );
    }
    return this.store.updateText(input);
  }

  public async shortIds(
    projectId: number,
    folioIds: string[],
  ): Promise<Record<string, number>> {
    return (await this.store?.shortIds(projectId, folioIds)) ?? {};
  }
}
