import { AlephaError } from "alepha";

/**
 * A project's own bot, as core names and draws it.
 */
export interface ProjectBotRef {
  id: string;
  /**
   * The project the bot belongs to: another project never reads its name.
   */
  projectId: number;
  /**
   * Absent once deleted.
   */
  handle?: string;
  name: string;
  sprite: string;
}

/**
 * What `@lore/chat`, which owns the `bots` rows, answers core with.
 */
export interface ProjectBotSource {
  /**
   * Bots by id, soft-deleted ones included, in one read.
   */
  byIds(ids: string[]): Promise<ProjectBotRef[]>;
  /**
   * A project's own live bots, by name: no built-in and no deleted one.
   */
  live(projectId: number): Promise<ProjectBotRef[]>;
}

/**
 * The port core reads project bots through (#E251): `@lore/chat` owns their
 * rows and fills it, as it does `BuiltinBotRegistry.registerOverrides`.
 * Unfilled, no project bot is known.
 */
export class ProjectBotDirectory {
  protected source?: ProjectBotSource;

  public register(source: ProjectBotSource): void {
    if (this.source) {
      throw new AlephaError("A project bot source is already registered");
    }
    this.source = source;
  }

  public async byIds(ids: string[]): Promise<ProjectBotRef[]> {
    if (!this.source || ids.length === 0) return [];
    return this.source.byIds(ids);
  }

  public async live(projectId: number): Promise<ProjectBotRef[]> {
    return (await this.source?.live(projectId)) ?? [];
  }
}
