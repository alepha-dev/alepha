import { HostUsageRegistry } from "@lore/core/api";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { prompts } from "../entities/prompts.ts";

/**
 * A prompt pinned to a host its project lost lets go of it (#Q4652): a
 * withdrawn loan, a deleted host or one moved out of its home left the
 * pin naming a host `AgentJobService.resolve` no longer finds, so every
 * run, a trigger's included, failed. Unpinned, the prompt runs on the
 * project's default Agent host. Core calls it through `HostUsageRegistry`
 * with what the lost host may be pinned as, and names what was unpinned on
 * the change's audit row. Nothing injects it:
 * `LorePromptsApi` lists it.
 */
export class PromptHostPins {
  protected readonly usage = $inject(HostUsageRegistry);
  protected readonly prompts = $repository(prompts);

  constructor() {
    this.usage.registerPins((values, projectId) =>
      this.release(values, projectId),
    );
  }

  /**
   * Clears `host` on the project's prompts naming the host by one of these
   * values (its slug or its id, both of which a run resolves), and answers
   * their names.
   */
  async release(values: string[], projectId: number): Promise<string[]> {
    const pinned = await this.prompts.findMany({
      where: { projectId: { eq: projectId }, host: { inArray: values } },
      columns: ["id", "name"],
      orderBy: [{ column: "name", direction: "asc" }],
    });
    if (!pinned.length) return [];
    await this.prompts.updateMany(
      { id: { inArray: pinned.map((row) => row.id) } },
      { host: null } as never,
    );
    return pinned.map((row) => row.name);
  }
}
