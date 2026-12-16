import type { MachineSummary } from "../../../../api/schemas/machineResourceSchema.ts";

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
}
