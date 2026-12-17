import { $hook, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";

import { MachineLink } from "./MachineLink.ts";

/**
 * The machine's inventory, whole: Lore replaces what it holds with each
 * `inventory` frame, so every module that reports one (the host, the
 * runners' tools) contributes a part here, and one frame carries them all.
 * It goes on every welcome, whether metrics run or not, and again whenever
 * the metrics reporter finds it due.
 */
export class MachineInventory {
  protected readonly log = $logger();
  protected readonly link = $inject(MachineLink);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly parts = new Map<
    string,
    () => Promise<Record<string, unknown> | undefined>
  >();

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.link.onWelcome(() => {
        void this.send().catch((error) =>
          this.log.warn("Could not send the inventory", { error }),
        );
      });
    },
  });

  /**
   * Add a part. `host` is spread at the top level; any other is under its
   * name, and left out when it answers undefined.
   */
  public register(
    name: string,
    part: () => Promise<Record<string, unknown> | undefined>,
  ): void {
    this.parts.set(name, part);
  }

  public async collect(): Promise<Record<string, unknown>> {
    const data: Record<string, unknown> = {};
    for (const [name, part] of this.parts) {
      try {
        const value = await part();
        if (value === undefined) continue;
        if (name === "host") Object.assign(data, value);
        else data[name] = value;
      } catch (error) {
        this.log.warn(`The inventory's ${name} part failed`, { error });
      }
    }
    return data;
  }

  /** Send the whole inventory now. */
  public async send(at = this.dateTime.nowISOString()): Promise<void> {
    this.link.send({ type: "inventory", at, data: await this.collect() });
  }
}
