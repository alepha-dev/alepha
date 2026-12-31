import { randomUUID } from "node:crypto";

import { $inject, Alepha } from "alepha";

import type { HostJob } from "../entities/hostJobs.ts";
import { AgentJobs } from "./AgentJobs.ts";
import { type HostJobFit, HostJobPlacement } from "./HostJobPlacement.ts";

/**
 * What a run of one agent in one lane asks of a project's machines, for a
 * list of hosts (#E274).
 */
export interface AgentHostPreviewAsk {
  lane?: "read" | "write" | "chat";
  agent?: string;
  agentAccount?: string;
}

/**
 * Where a run that names no machine would go now (#E274).
 */
export interface AgentHostPreview {
  /**
   * Each machine of the project against the run, by id.
   */
  fits: Map<string, HostJobFit>;
  /**
   * The machine Auto would take now, by slug.
   */
  machine?: string;
  /**
   * Why the run would wait, when no machine would take it now.
   */
  waits?: string;
}

/**
 * The machine Auto would take for a run, and each machine's free slots and
 * reason when it does not fit (#E274): what `listProjectAgentHosts` and
 * `listPromptHosts` answer for a lane and an agent. The agent is settled
 * as a run settles it, the project's default when none is asked.
 */
export class AgentHostPlacementPreview {
  protected readonly alepha = $inject(Alepha);
  protected readonly placement = $inject(HostJobPlacement);

  public async preview(
    projectId: number,
    ask: AgentHostPreviewAsk = {},
  ): Promise<AgentHostPreview> {
    const lane = ask.lane ?? "read";
    let input: HostJob["input"];
    let refusal: string | undefined;
    try {
      // `AgentJobs` reaches the runner `@lore/prompts` registers; resolving
      // for chat reads it with Prompts off too, as the hosts list does.
      const resolved = await this.alepha.inject(AgentJobs).resolve(
        projectId,
        {
          ...(ask.agent ? { agent: ask.agent } : {}),
          ...(ask.agentAccount ? { agentAccount: ask.agentAccount } : {}),
        },
        { forChat: true },
      );
      input = AgentHostPlacementPreview.inputOf(lane, resolved.agent, {
        ...(resolved.hostLogin ? { hostLogin: true } : {}),
        ...(resolved.account ? { agentAccount: resolved.account } : {}),
      });
    } catch (error) {
      refusal = error instanceof Error ? error.message : String(error);
      input = AgentHostPlacementPreview.inputOf(
        lane,
        ask.agent,
        ask.agent ? { hostLogin: true } : {},
      );
    }
    const job = { projectId, kind: "agent" as const, input };
    const fits = await this.placement.survey(job);
    const { machineId } = await this.placement.choose(job, undefined, {
      fits,
      last: null,
    });
    const chosen = fits.find((it) => it.machineId === machineId);
    return {
      fits: new Map(fits.map((it) => [it.machineId, it])),
      ...(chosen && !refusal
        ? { machine: chosen.slug }
        : { waits: refusal ?? HostJobPlacement.waitReason(fits) }),
    };
  }

  /**
   * One machine's part of a preview, as a hosts list answers it: its free
   * and total slots in the lane, and why it does not fit, or not now.
   */
  public static fitOf(
    preview: AgentHostPreview,
    machineId: string,
  ): {
    slots?: { free: number; total: number };
    online?: boolean;
    refusal?: string;
    waits?: string;
  } {
    const fit = preview.fits.get(machineId);
    if (!fit) return {};
    return {
      slots: { free: fit.free, total: fit.width },
      online: fit.online,
      ...(fit.refusal ? { refusal: fit.refusal } : {}),
      ...(fit.waits ? { waits: fit.waits } : {}),
    };
  }

  /**
   * The machine Auto would take, or why the run would wait.
   */
  public static autoOf(preview: AgentHostPreview): {
    machine?: string;
    waits?: string;
  } {
    return {
      ...(preview.machine ? { machine: preview.machine } : {}),
      ...(preview.waits ? { waits: preview.waits } : {}),
    };
  }

  /**
   * A job's input for the chooser: the lane and the agent, in a workspace
   * of its own, since a preview holds none.
   */
  public static inputOf(
    lane: "read" | "write" | "chat",
    agent: string | undefined,
    extra: Partial<HostJob["input"]>,
  ): HostJob["input"] {
    return {
      ...(agent ? { agent } : {}),
      lane,
      workspace: `preview-${randomUUID()}`,
      source: { mode: lane === "write" ? "write" : "none" },
      timeoutSeconds: 60,
      ...extra,
    } as HostJob["input"];
  }
}
