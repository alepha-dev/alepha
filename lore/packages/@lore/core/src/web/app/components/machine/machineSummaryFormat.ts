import type {
  MachineResource,
  MachineSummary,
} from "../../../../api/schemas/machineResourceSchema.ts";

/**
 * The Machines list's presets (#Q5275), each a value of its `status` filter.
 */
export const machineStatusValues = [
  "online",
  "offline",
  "busy",
  "upgrade",
  "warnings",
] as const;

export type MachineStatus = (typeof machineStatusValues)[number];

/**
 * The Machines list's filter values, as its table hands them over.
 */
export interface MachineFilterValues {
  search?: string;
  status?: MachineStatus[];
  module?: string[];
  agent?: string[];
  platform?: string[];
  lent?: string[];
}

/**
 * How the Machines list writes a machine's summary (#Q5273): its capacity,
 * its jobs per lane and the order the Jobs column sorts in. Pure, so the
 * cells and their spec read the same answer.
 */
export class MachineSummaryFormat {
  /**
   * The CPU model as a person names it: `i7-8850H` for an Intel, the chip
   * for Apple silicon (`Apple M1 Pro`), the model as given otherwise.
   */
  public static cpuName(model: string | undefined): string | undefined {
    if (!model) return undefined;
    const trimmed = model.replace(/\s+/g, " ").trim();
    if (trimmed.startsWith("Apple ")) return trimmed;
    const intel = /Core\(TM\)\s+(\S+)/.exec(trimmed);
    if (intel) return intel[1];
    const ryzen = /(Ryzen \d+ \S+)/.exec(trimmed);
    if (ryzen) return ryzen[1];
    return trimmed
      .replace(/\((R|TM)\)/g, "")
      .replace(/\s+(CPU|Processor)\b.*$/i, "")
      .replace(/\s+@.*$/, "")
      .trim();
  }

  /**
   * `12 × i7-8850H · 31 GB`, each part left out when the machine did not
   * report it; undefined with none.
   */
  public static capacity(
    hardware: MachineSummary["hardware"],
  ): string | undefined {
    if (!hardware) return undefined;
    const cpu = MachineSummaryFormat.cpuName(hardware.cpuModel);
    const cores =
      hardware.cpus !== undefined && cpu
        ? `${hardware.cpus} × ${cpu}`
        : hardware.cpus !== undefined
          ? `${hardware.cpus} CPU`
          : cpu;
    const memory =
      hardware.memoryTotal !== undefined
        ? `${Math.round(hardware.memoryTotal / 1024 ** 3)} GB`
        : undefined;
    const parts = [cores, memory].filter(Boolean);
    return parts.length ? parts.join(" · ") : undefined;
  }

  /**
   * Compact single-line hardware capacity for table cells (`12c · 31 GB`),
   * leaving the full CPU model name for the tooltip (`capacity`).
   */
  public static capacityCompact(
    hardware: MachineSummary["hardware"],
  ): string | undefined {
    if (!hardware) return undefined;
    const cores = hardware.cpus !== undefined ? `${hardware.cpus}c` : undefined;
    const memory =
      hardware.memoryTotal !== undefined
        ? `${Math.round(hardware.memoryTotal / 1024 ** 3)} GB`
        : undefined;
    const parts = [cores, memory].filter(Boolean);
    return parts.length
      ? parts.join(" · ")
      : MachineSummaryFormat.capacity(hardware);
  }

  /**
   * Whether the write lane is full: a machine that takes no other code
   * change until a job ends.
   */
  public static busy(jobs: MachineSummary["jobs"]): boolean {
    return !!jobs && jobs.running.write >= jobs.width.write;
  }

  /**
   * The Jobs column's sort value: busy machines first, then by how much of
   * their width runs or waits; a machine that runs no jobs last.
   */
  public static jobsRank(jobs: MachineSummary["jobs"]): number {
    if (!jobs) return -1;
    const running = jobs.running.write + jobs.running.read + jobs.running.chat;
    return (MachineSummaryFormat.busy(jobs) ? 1000 : 0) + running + jobs.queued;
  }

  /**
   * Whether a machine is in one of the presets: Busy is a full write lane or
   * a job waiting, Can upgrade a Bay behind this Lore's, Has warnings a
   * doctor check that warns or fails.
   */
  public static is(machine: MachineResource, status: MachineStatus): boolean {
    const summary = machine.summary;
    switch (status) {
      case "online":
        return machine.online;
      case "offline":
        return !machine.online;
      case "busy":
        return (
          MachineSummaryFormat.busy(summary?.jobs ?? null) ||
          (summary?.jobs?.queued ?? 0) > 0
        );
      case "upgrade":
        // A pre-release reads `custom`, and is upgradable all the same (#Q5296).
        return summary?.version === "behind" || machine.upgradable;
      case "warnings":
        return (
          summary?.health.state === "warn" || summary?.health.state === "fail"
        );
    }
  }

  /**
   * Whether a machine passes the list's filters: any of the values of one
   * filter, every filter at once.
   */
  public static matches(
    machine: MachineResource,
    values: MachineFilterValues,
  ): boolean {
    const any = <V>(chosen: V[] | undefined, test: (value: V) => boolean) =>
      !chosen?.length || chosen.some(test);
    const search = values.search?.toLowerCase().trim();
    const modules = new Set([
      ...machine.modules,
      ...(machine.ingress && machine.ingress !== "none" ? ["ingress"] : []),
    ]);
    return (
      (!search ||
        [machine.slug, machine.label, machine.summary?.hostname].some((it) =>
          it?.toLowerCase().includes(search),
        )) &&
      any(values.status, (status) =>
        MachineSummaryFormat.is(machine, status),
      ) &&
      any(values.module, (module) => modules.has(module)) &&
      any(values.agent, (agent) =>
        (machine.summary?.agents ?? []).includes(agent),
      ) &&
      any(values.platform, (platform) => machine.platform === platform) &&
      any(values.lent, (id) =>
        (machine.summary?.lends ?? []).some(
          (it) => !it.home && String(it.id) === id,
        ),
      )
    );
  }
}
