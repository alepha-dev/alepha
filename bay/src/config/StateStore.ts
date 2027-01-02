import { $logger } from "alepha/logger";

import { type BayState, stateSchema } from "../schemas/stateSchema.ts";
import { JsonFile } from "./JsonFile.ts";

/**
 * `state.json`, the daemon's own record, written atomically after every
 * change.
 *
 * Writes go through one queue, so two updates never interleave their read
 * and their write. `freeze()` stops them (the self-upgrade does it while two
 * Bays share the machine, so the outgoing one never overwrites what the
 * incoming one wrote); updates made while frozen stay in memory only.
 *
 * `close()` is the daemon's stop: it waits for every write already queued,
 * each as the state was when it was queued, and any update from the close
 * on changes memory only. A module that writes after the daemon stopped
 * (the inventory's runners part after its probe, the metrics reporter, an
 * operation outliving its part's stop) then never writes a state file the
 * daemon no longer owns: that record is lost with the process.
 */
export class StateStore {
  protected readonly log = $logger();
  protected path?: string;
  protected state: BayState = stateSchema.parse({});
  protected queue: Promise<void> = Promise.resolve();
  protected frozen = false;
  protected closed = false;

  public get current(): BayState {
    return this.state;
  }

  public get isFrozen(): boolean {
    return this.frozen;
  }

  public async load(path: string): Promise<BayState> {
    this.path = path;
    this.closed = false;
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
   * Change the state and persist it. Resolves once written (or, frozen or
   * closed, once changed in memory).
   */
  public update(change: (state: BayState) => void): Promise<void> {
    change(this.state);
    if (this.closed) {
      return Promise.resolve();
    }
    // The state as it is now: a write still queued when the store closes
    // must not carry an update made after the close.
    const snapshot = structuredClone(this.state);
    const next = this.queue.then(() => this.persist(snapshot));
    this.queue = next.catch((error) => {
      this.log.error("state.json could not be written", error);
    });
    return next;
  }

  /**
   * Change the state, going on when `state.json` cannot be written (a full
   * disk, a read-only mount): the change holds in memory, the failure is
   * logged, and the next write carries it (#Q6925). For a write nobody awaits,
   * where a rejection would end Bay and the apps it serves with it, or one
   * that must not stop what follows. What has to be on disk before the next
   * step uses {@link update}.
   */
  public async record(change: (state: BayState) => void): Promise<void> {
    await this.update(change).catch(() => {});
  }

  protected async persist(snapshot: BayState = this.state): Promise<void> {
    if (this.frozen || !this.path) {
      return;
    }
    await JsonFile.write(this.path, snapshot);
  }

  /**
   * Wait for the writes already queued, and write nothing after them until
   * the next `load`.
   */
  public async close(): Promise<void> {
    this.closed = true;
    await this.queue;
  }

  public freeze(): void {
    this.frozen = true;
  }

  /**
   * Write again, starting with what changed while frozen. Never rejects: a
   * disk that refuses it must not end a handoff's only Bay (#Q6927).
   */
  public async thaw(): Promise<void> {
    this.frozen = false;
    await this.record(() => {});
  }
}
