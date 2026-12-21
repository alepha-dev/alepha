import { AlephaError } from "alepha";

/**
 * Reads a quest's status by its number (#Q5804): Plan registers it, so
 * `@lore/chat` asks a wake on a quest (`session_wake_on`) without importing
 * Plan. Answers `undefined` for no such quest, or with no reader (Plan off).
 */
export type QuestStatusReader = (
  projectId: number,
  shortId: number,
) => Promise<{ status: string; title: string } | undefined>;

/**
 * Core port to Plan's quest status (#Q5804).
 */
export class QuestStatusPort {
  protected reader?: QuestStatusReader;

  public register(reader: QuestStatusReader): void {
    if (this.reader) {
      throw new AlephaError("A quest status reader is already registered");
    }
    this.reader = reader;
  }

  public async read(
    projectId: number,
    shortId: number,
  ): Promise<{ status: string; title: string } | undefined> {
    return this.reader?.(projectId, shortId);
  }
}
