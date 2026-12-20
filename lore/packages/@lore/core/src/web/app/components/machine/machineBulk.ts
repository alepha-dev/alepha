import type { MachineResource } from "../../../../api/schemas/machineResourceSchema.ts";

/** The Machines list's bulk actions (#Q5276). */
export type MachineBulkKind =
  | "upgrade"
  | "restart"
  | "lend"
  | "unlend"
  | "config";

/** What one machine of a bulk action came to: done, or the server's refusal. */
export interface MachineBulkResult {
  slug: string;
  ok: boolean;
  error?: string;
}

/**
 * Which of the selected machines a bulk action touches. Every write goes
 * through the machine's home project, which refuses a borrowed one, and its
 * `can` is the home's: so a row fits when this project is its home and the
 * matching `can` holds. The rest are named in the confirm, never sent.
 */
export class MachineBulk {
  /**
   * Whether at least one bulk action applies to this machine. Every bulk
   * action runs through the home project and requires either `can.update`
   * (config, restart, upgrade) or `can.lend` (lend, unlend); borrowed or
   * read-only machines never have a bulk action to offer (#Q5723).
   */
  public static hasAny(machine: MachineResource): boolean {
    return machine.home && (machine.can.update || machine.can.lend);
  }

  public static fits(
    machine: MachineResource,
    kind: MachineBulkKind,
    otherProjectId?: number,
    upgradingIds?: ReadonlySet<string>,
  ): boolean {
    if (!machine.home) return false;
    switch (kind) {
      case "upgrade":
        return (
          machine.can.update &&
          machine.upgradable &&
          !machine.pendingUpgradeVersion &&
          !upgradingIds?.has(machine.id)
        );
      case "restart":
        return machine.can.update && machine.online;
      case "config":
        return machine.can.update;
      case "lend":
        return (
          machine.can.lend &&
          otherProjectId !== undefined &&
          !machine.projectIds.includes(otherProjectId)
        );
      case "unlend":
        return (
          machine.can.lend &&
          otherProjectId !== undefined &&
          machine.projectIds.includes(otherProjectId)
        );
    }
  }

  public static split(
    machines: MachineResource[],
    kind: MachineBulkKind,
    otherProjectId?: number,
    upgradingIds?: ReadonlySet<string>,
  ): { fit: MachineResource[]; left: MachineResource[] } {
    const fit = machines.filter((it) =>
      MachineBulk.fits(it, kind, otherProjectId, upgradingIds),
    );
    return { fit, left: machines.filter((it) => !fit.includes(it)) };
  }

  /**
   * Runs one call per machine, all at once, and reports each: a refusal is
   * the server's own message, never re-decided here.
   */
  public static async run(
    machines: MachineResource[],
    act: (machine: MachineResource) => Promise<unknown>,
  ): Promise<MachineBulkResult[]> {
    const settled = await Promise.allSettled(machines.map((it) => act(it)));
    return settled.map((outcome, index) => ({
      slug: machines[index]!.slug,
      ok: outcome.status === "fulfilled",
      ...(outcome.status === "rejected"
        ? {
            error:
              outcome.reason instanceof Error
                ? outcome.reason.message
                : String(outcome.reason),
          }
        : {}),
    }));
  }
}
