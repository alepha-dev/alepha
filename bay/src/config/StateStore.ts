import { $logger } from "alepha/logger";

import { JsonFile } from "./JsonFile.ts";
import { type BayState, stateSchema } from "./stateSchema.ts";

/**
 * `state.json`, the daemon's own record, written atomically after every
 * change.
 *
 * Writes go through one queue, so two updates never interleave their read
 * and their write. `freeze()` stops them (the self-upgrade does it while two
 * Bays share the machine, so the outgoing one never overwrites what the
 * incoming one wrote); updates made while frozen stay in memory only.
 */
export class StateStore {
  protected readonly log = $logger();
  protected path?: string;
  protected state: BayState = stateSchema.parse({});
  protected queue: Promise<void> = Promise.resolve();
  protected frozen = false;

  public get current(): BayState {
    return this.state;
  }

  public get isFrozen(): boolean {
    return this.frozen;
  }

  public async load(path: string): Promise<BayState> {
    this.path = path;
    const raw = await JsonFile.read(path);
    const parsed = stateSchema.safeParse(raw ?? {});
    if (!parsed.success) {
      // A state file this Bay cannot read is rebuilt, not fatal: everything
      // in it is runtime and is learned again.
      this.log.warn(`${path} is not valid, starting from an empty state`);
      this.state = stateSchema.parse({});
    } else {
      this.state = parsed.data;
    }
    return this.state;
  }

  /**
   * Change the state and persist it. Resolves once written (or, frozen,
   * once changed in memory).
   */
  public update(change: (state: BayState) => void): Promise<void> {
    change(this.state);
    const next = this.queue.then(() => this.persist());
    this.queue = next.catch((error) => {
      this.log.error("state.json could not be written", error);
    });
    return next;
  }

  protected async persist(): Promise<void> {
    if (this.frozen || !this.path) {
      return;
    }
    await JsonFile.write(this.path, this.state);
  }

  public freeze(): void {
    this.frozen = true;
  }

  public async thaw(): Promise<void> {
    this.frozen = false;
    await this.update(() => {});
  }
}
