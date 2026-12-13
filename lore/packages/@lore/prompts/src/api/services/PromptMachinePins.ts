import { MachineUsageRegistry } from "@lore/core/api";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { promptQueue } from "../entities/promptQueue.ts";
import { prompts } from "../entities/prompts.ts";

/**
 * A prompt pinned to a machine its project lost lets go of it (#Q4652): an
 * ended loan or a deleted machine would leave the pin naming a machine no
 * run finds, so every run, a trigger's included, would fail. Unpinned, the
 * prompt runs on the project's default machine. A renamed machine is
 * followed instead (#Q4677): the pins and the queued runs naming its old
 * slug take the new one. Nothing injects it: `LorePromptsApi` lists it.
 */
export class PromptMachinePins {
  protected readonly usage = $inject(MachineUsageRegistry);
  protected readonly prompts = $repository(prompts);
  protected readonly queue = $repository(promptQueue);

  constructor() {
    this.usage.registerPins((values, projectId) =>
      this.release(values, projectId),
    );
    this.usage.registerPinRenames((from, to, projectId) =>
      this.rename(from, to, projectId),
    );
  }

  async rename(from: string, to: string, projectId: number): Promise<void> {
    const where = { projectId: { eq: projectId }, host: { eq: from } };
    await this.prompts.updateMany(where, { host: to });
    await this.queue.updateMany(where, { host: to });
  }

  async release(values: string[], projectId: number): Promise<void> {
    await this.prompts.updateMany(
      { projectId: { eq: projectId }, host: { inArray: values } },
      { host: null } as never,
    );
  }
}
