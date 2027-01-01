import { PromptRegistry } from "@lore/core/api";
import { $hook, $inject } from "alepha";
import { $logger } from "alepha/logger";
import { $repository, DatabaseProvider } from "alepha/orm";

import { type Prompt, prompts } from "../entities/prompts.ts";
import { PromptService } from "./PromptService.ts";
import { PromptTriggers } from "./PromptTriggers.ts";

/**
 * A custom prompt whose name a new built-in takes (#Q6878): Lore gained
 * `vendor-sync` while two projects had written their own. The registry wins
 * on the name, so the project's words would be used by nothing, listed twice
 * and impossible to delete.
 *
 * At each start, every such row is split in two:
 *
 * - **The row becomes the built-in's**, with its trigger, settings, pins and
 *   past runs: what ran on a schedule still does.
 * - **The words move to a free name** (`vendor-sync-custom`), with the same
 *   source, place to run and rules, and no trigger: the project reads them,
 *   runs them by hand or deletes them.
 *
 * When the built-in cannot take the row over, because the project cannot use
 * it (`needs`) or because its args leave the trigger with an empty one, the
 * prompt is only renamed: its trigger goes on with its own words, rather than
 * staying on a row nobody sees or whose every run is refused.
 *
 * At the start, since a built-in only arrives with a new version of Lore, and
 * its name is refused to a new custom prompt from then on. Nothing injects
 * it: `LorePromptsApi` lists it.
 */
export class ShadowedPrompts {
  protected readonly log = $logger();
  protected readonly registry = $inject(PromptRegistry);
  protected readonly prompts = $inject(PromptService);
  protected readonly triggers = $inject(PromptTriggers);
  protected readonly database = $inject(DatabaseProvider);
  protected readonly rows = $repository(prompts);

  protected readonly onReady = $hook({
    on: "ready",
    handler: async () => {
      try {
        await this.repair();
      } catch (error) {
        this.log.warn("The shadowed prompts could not be read", { error });
      }
    },
  });

  /**
   * Splits every custom prompt holding a built-in's name; answers how many.
   * One that fails is logged, and tried again at the next start.
   */
  public async repair(): Promise<number> {
    const names = this.registry.all().map((it) => it.name);
    if (!names.length) return 0;
    const shadowed = await this.rows.findMany({
      where: { builtin: { eq: false }, name: { inArray: names } },
      columns: ["id", "projectId", "name"],
    });
    let repaired = 0;
    for (const { id, projectId, name } of shadowed) {
      try {
        const usable = (await this.prompts.usable(projectId)).some(
          (it) => it.name === name,
        );
        const movedTo = await this.split(id, usable);
        if (!movedTo) continue;
        repaired += 1;
        this.log.info("A custom prompt gave its name to a built-in", {
          projectId,
          name,
          movedTo,
        });
      } catch (error) {
        this.log.warn("A shadowed prompt could not be repaired", {
          projectId,
          name,
          error,
        });
      }
    }
    return repaired;
  }

  /**
   * The name the words moved to, or nothing when another replica, starting
   * at the same time, split the row first.
   */
  protected async split(
    id: string,
    usable: boolean,
  ): Promise<string | undefined> {
    return this.database.transactional(async () => {
      const row = await this.rows.findOne({ where: { id: { eq: id } } });
      if (!row || row.builtin) return undefined;
      const name = await this.freeName(row.projectId, row.name);
      const argValues = this.argValuesOf(row);
      const takenOver = usable && this.takesTrigger({ ...row, argValues });
      const claimed = await this.rows.updateMany(
        {
          id: { eq: row.id },
          builtin: { eq: false },
          name: { eq: row.name },
        },
        (takenOver
          ? {
              builtin: true,
              argValues: argValues ?? null,
              // A built-in's are the registry's, never stored.
              title: null,
              description: null,
              text: null,
              args: null,
              concurrency: null,
              branch: null,
              pipeline: null,
            }
          : { name }) as never,
      );
      if (claimed.length === 0) return undefined;
      if (takenOver) await this.rows.create({ ...this.wordsOf(row), name });
      return name;
    });
  }

  /**
   * Whether the row's trigger fills every arg of the built-in: the check a
   * write of it would go through.
   */
  protected takesTrigger(row: Prompt): boolean {
    const builtin = this.registry.get(row.name);
    try {
      this.triggers.patch(this.prompts.toResource(builtin, undefined), row, {});
      return true;
    } catch {
      return false;
    }
  }

  /**
   * The custom prompt as it was, without what stays on the built-in's row:
   * its events and schedule, its pins and the trace of its runs.
   */
  protected wordsOf(row: Prompt): Omit<Prompt, "id"> {
    const {
      id: _id,
      createdAt: _createdAt,
      updatedAt: _updatedAt,
      eventKeys: _eventKeys,
      schedule: _schedule,
      dailyHour: _dailyHour,
      weekday: _weekday,
      nextRunAt: _nextRunAt,
      pending: _pending,
      pendingJobId: _pendingJobId,
      pendingEvent: _pendingEvent,
      pendingAt: _pendingAt,
      pins: _pins,
      consecutiveFailures: _consecutiveFailures,
      lastJobId: _lastJobId,
      lastRunAt: _lastRunAt,
      lastSkippedAt: _lastSkippedAt,
      lastSkippedReason: _lastSkippedReason,
      ...words
    } = row;
    return words as Omit<Prompt, "id">;
  }

  /**
   * The stored values the built-in's args take. Another one would have the
   * next write of its trigger refused, for an arg the prompt does not have.
   */
  protected argValuesOf(row: Prompt): Record<string, string> | undefined {
    const args = this.registry.get(row.name)?.args ?? [];
    const kept = Object.entries(row.argValues ?? {}).filter(([name, value]) => {
      const arg = args.find((it) => it.name === name);
      if (!arg) return false;
      return (
        arg.type !== "choice" ||
        (!!arg.accepts?.includes(value) && !arg.confirm?.includes(value))
      );
    });
    return kept.length ? Object.fromEntries(kept) : undefined;
  }

  /**
   * `<name>-custom`, then `<name>-custom-2` and on: held by no prompt of the
   * project and by no built-in.
   */
  protected async freeName(projectId: number, name: string): Promise<string> {
    const rows = await this.rows.findMany({
      where: { projectId: { eq: projectId } },
      columns: ["name"],
    });
    const taken = new Set(rows.map((it) => it.name));
    // A name is at most 64 characters.
    const base = `${name.slice(0, 50)}-custom`;
    let free = base;
    for (let n = 2; taken.has(free) || this.registry.get(free); n++) {
      free = `${base}-${n}`;
    }
    return free;
  }
}
