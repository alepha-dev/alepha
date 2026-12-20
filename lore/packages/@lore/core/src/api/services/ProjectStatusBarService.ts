import { $inject } from "alepha";
import { RankService } from "alepha/api/organizations";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";

import { projects } from "../entities/projects.ts";
import type { AccountQuotaWindow } from "../schemas/accountQuotaWindowSchema.ts";
import type { HostJobToolQuota } from "../schemas/hostInventoryJobsSchema.ts";
import { JOB_MERGE_POLICY_DEFAULT } from "../schemas/jobMergePolicy.ts";
import type { ProjectStatusBar } from "../schemas/projectStatusBarSchema.ts";
import { AccountService } from "./AccountService.ts";
import { AgentAccountService } from "./AgentAccountService.ts";
import { AgentJobs } from "./AgentJobs.ts";
import { HostJobs } from "./HostJobs.ts";
import { JobPullRequestLander } from "./JobPullRequestLander.ts";
import { JobSessions } from "./JobSessions.ts";
import { MachineConsoleService } from "./MachineConsoleService.ts";
import { ProjectSecurityService } from "./ProjectSecurityService.ts";
import { PromptRegistry } from "./PromptRegistry.ts";
import { QualityService } from "./QualityService.ts";

/**
 * Aggregates the core signals shown in the desktop project status bar
 * (#Q5518): the Quest Flow branches waiting to land and the landing job
 * (#Q5777), default agent quota, online/offline machines, and latest quality coverage.
 *
 * Every read stays strictly inside Lore's database and in-memory state: no
 * outbound calls to GitHub, GitLab, or agent providers happen on read.
 * Permissions are checked per slice so missing a narrower permission omits
 * only that slice instead of failing the whole status bar.
 */
export class ProjectStatusBarService {
  protected readonly projects = $repository(projects);
  protected readonly lander = $inject(JobPullRequestLander);
  protected readonly jobSessions = $inject(JobSessions);
  protected readonly agentJobs = $inject(AgentJobs);
  protected readonly promptRegistry = $inject(PromptRegistry);
  protected readonly accountService = $inject(AccountService);
  protected readonly agentAccounts = $inject(AgentAccountService);
  protected readonly hostJobs = $inject(HostJobs);
  protected readonly machineConsole = $inject(MachineConsoleService);
  protected readonly quality = $inject(QualityService);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly ranks = $inject(RankService);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * Reads every core status-bar slice the viewer is allowed to see for
   * `projectId`.
   */
  public async get(
    projectId: number,
    user: UserAccountToken,
  ): Promise<ProjectStatusBar> {
    const [project, capabilityRows] = await Promise.all([
      this.projects.findOne(
        { where: { id: { eq: projectId } } },
        { cache: { ttl: ProjectSecurityService.PROJECT_CACHE_TTL_MS } },
      ),
      this.security.capabilityRowsOf(projectId),
    ]);
    if (!project) return {};

    const organizationId = project.organizationId;
    const [canMachineRead, canAccountRead, canQualityRead] = organizationId
      ? await Promise.all([
          this.ranks.can(organizationId, "machine:read", user),
          this.ranks.can(organizationId, "account:read", user),
          this.ranks.can(organizationId, "quality:read", user),
        ])
      : [false, false, false];

    const hasPrompts = capabilityRows.some((row) => row.key === "prompts");
    const reportsRow = capabilityRows.find((row) => row.key === "reports");
    const hasQualityOption = Boolean(reportsRow?.options?.quality);
    const mergePolicy = project.jobMergePolicy ?? JOB_MERGE_POLICY_DEFAULT;

    const [landingSlice, quotaSlice, machineSlice, coverageSlice] =
      await Promise.all([
        this.landingOf(projectId, canMachineRead, hasPrompts, mergePolicy),
        this.agentQuotaOf(
          projectId,
          project.defaultMachineId ?? undefined,
          canAccountRead,
        ),
        this.machinesOf(projectId, user, canMachineRead),
        this.coverageOf(projectId, canQualityRead, hasQualityOption),
      ]);

    return {
      ...(landingSlice ? { landing: landingSlice } : {}),
      ...(quotaSlice ? { agentQuota: quotaSlice } : {}),
      ...(machineSlice ? { machines: machineSlice } : {}),
      ...(coverageSlice ? { coverage: coverageSlice } : {}),
    };
  }

  protected async landingOf(
    projectId: number,
    canMachineRead: boolean,
    hasPrompts: boolean,
    mergePolicy: string,
  ): Promise<ProjectStatusBar["landing"]> {
    const [branches, job] = await Promise.all([
      this.lander.landingBranches(projectId),
      canMachineRead
        ? this.lander.activeLandingJob(projectId)
        : Promise.resolve(undefined),
    ]);
    if (branches.length === 0 && !job) return undefined;

    const mayLand =
      canMachineRead &&
      hasPrompts &&
      mergePolicy !== "review" &&
      branches.length > 0 &&
      !job &&
      Boolean(this.promptRegistry.get(JobPullRequestLander.LANDING_PROMPT));
    const canLand =
      mayLand &&
      (await this.agentJobs.choices(projectId).catch(() => [])).length > 0;
    const sessionRoomId = job
      ? (await this.jobSessions.roomIdsForJobs([job.id])).get(job.id)
      : undefined;

    return {
      branches: branches.map((it) => ({
        kind: it.kind,
        number: it.number,
        branch: it.branch,
        title: it.title,
      })),
      ...(job
        ? {
            job: {
              id: job.id,
              status: job.status,
              ...(sessionRoomId ? { sessionRoomId } : {}),
            },
          }
        : {}),
      canLand,
    };
  }

  protected async agentQuotaOf(
    projectId: number,
    defaultMachineId: string | undefined,
    canAccountRead: boolean,
  ): Promise<ProjectStatusBar["agentQuota"]> {
    if (!canAccountRead) return undefined;

    const hostDefault = await this.agentAccounts.defaultAgentOf(projectId);
    if (hostDefault) {
      return this.hostQuotaOf(projectId, defaultMachineId, hostDefault);
    }

    const accounts = await this.accountService.list(projectId, {
      capability: AgentAccountService.CAPABILITY,
    });
    const defaultAccount = accounts.find((account) =>
      account.defaultFor.includes(AgentAccountService.CAPABILITY),
    );
    if (defaultAccount) {
      return this.accountQuotaOf(
        defaultAccount.name,
        defaultAccount.provider,
        defaultAccount.quota,
        Boolean(defaultAccount.exhaustion),
      );
    }

    if (accounts.length === 0) {
      return this.hostQuotaOf(projectId, defaultMachineId, undefined);
    }

    return undefined;
  }

  protected accountQuotaOf(
    name: string,
    provider: string,
    quota: AccountQuotaWindow[] | undefined,
    exhausted: boolean,
  ): ProjectStatusBar["agentQuota"] {
    const raw = quota ?? [];
    if (raw.length === 0 && !exhausted) return undefined;

    const now = this.dateTime.nowMillis();
    const isReset = (window: AccountQuotaWindow) =>
      window.resetsAt !== undefined && Date.parse(window.resetsAt) <= now;

    const windows = raw
      .filter((window) => window.utilization !== undefined || isReset(window))
      .map((window) => {
        const reset = isReset(window);
        return {
          label: this.formatWindowLabel(window.window),
          status: reset ? "allowed" : window.status,
          usedPercent: reset
            ? 0
            : Math.max(
                0,
                Math.min(100, Math.round((window.utilization ?? 0) * 100)),
              ),
          ...(window.resetsAt && !reset ? { resetsAt: window.resetsAt } : {}),
          ...(window.overage ? { overage: true } : {}),
        };
      });

    const limitedUntil = raw
      .filter(
        (window) =>
          window.status === "rejected" &&
          !window.overage &&
          window.resetsAt &&
          !isReset(window),
      )
      .map((window) => window.resetsAt as string)
      .sort()
      .at(-1);

    const asOf = raw
      .map((window) => window.seenAt)
      .sort()
      .at(-1);

    if (windows.length === 0 && !exhausted && !limitedUntil) {
      return undefined;
    }

    return {
      name,
      provider,
      source: "account",
      ...(exhausted ? { exhausted: true } : {}),
      ...(limitedUntil ? { limitedUntil } : {}),
      ...(asOf ? { asOf } : {}),
      windows,
    };
  }

  protected async hostQuotaOf(
    projectId: number,
    defaultMachineId: string | undefined,
    preferredAgent: string | undefined,
  ): Promise<ProjectStatusBar["agentQuota"]> {
    const host = await this.hostJobs.defaultAgentHost(
      projectId,
      defaultMachineId,
    );
    const quotas = host?.hostAgentQuotas;
    if (!quotas) return undefined;

    const agentName = preferredAgent
      ? quotas[preferredAgent]?.length
        ? preferredAgent
        : undefined
      : Object.keys(quotas).find((key) => (quotas[key]?.length ?? 0) > 0);
    if (!agentName) return undefined;

    const buckets: HostJobToolQuota[] = quotas[agentName] ?? [];
    if (buckets.length === 0) return undefined;

    const now = this.dateTime.nowMillis();
    const primaryGroup = buckets[0]?.group;
    const filtered = primaryGroup
      ? buckets.filter((bucket) => bucket.group === primaryGroup)
      : buckets;

    const windows = filtered.map((bucket) => {
      const reset =
        bucket.resetsAt !== undefined && Date.parse(bucket.resetsAt) <= now;
      const usedPercent = reset
        ? 0
        : Math.max(0, Math.min(100, Math.round(bucket.usedPercent)));
      return {
        label: bucket.label,
        status:
          usedPercent >= 100
            ? "rejected"
            : usedPercent >= 80
              ? "allowed_warning"
              : "allowed",
        usedPercent,
        ...(bucket.resetsAt && !reset ? { resetsAt: bucket.resetsAt } : {}),
      };
    });

    return {
      name: `${agentName} (${host.slug})`,
      provider: agentName,
      source: "host",
      windows,
    };
  }

  protected async machinesOf(
    projectId: number,
    user: UserAccountToken,
    canMachineRead: boolean,
  ): Promise<ProjectStatusBar["machines"]> {
    if (!canMachineRead) return undefined;
    const list = await this.machineConsole.list(projectId, user);
    if (list.length === 0) return undefined;

    const items = list.map((machine) => {
      const jobs = machine.summary?.jobs;
      const load = machine.summary?.load;
      const runningJobs = jobs
        ? jobs.running.write + jobs.running.read + jobs.running.chat
        : 0;
      const maxJobs = jobs
        ? jobs.width.write + jobs.width.read + jobs.width.chat
        : 0;
      return {
        id: machine.id,
        slug: machine.slug,
        ...(machine.label ? { label: machine.label } : {}),
        online: machine.online,
        ...(machine.default ? { default: true } : {}),
        upgradable: machine.upgradable,
        ...(machine.version ? { version: machine.version } : {}),
        ...(load?.cpu !== undefined ? { cpu: Math.round(load.cpu) } : {}),
        ...(load?.memory !== undefined
          ? { memory: Math.round(load.memory) }
          : {}),
        ...(load?.disk !== undefined ? { disk: Math.round(load.disk) } : {}),
        runningJobs,
        maxJobs,
        queuedJobs: jobs?.queued ?? 0,
        ...(machine.offlineSince ? { offlineSince: machine.offlineSince } : {}),
      };
    });

    const online = items.filter((item) => item.online).length;
    return {
      online,
      offline: items.length - online,
      total: items.length,
      upgradable: items.filter((item) => item.upgradable).length,
      items,
    };
  }

  protected async coverageOf(
    projectId: number,
    canQualityRead: boolean,
    hasQualityOption: boolean,
  ): Promise<ProjectStatusBar["coverage"]> {
    if (!canQualityRead || !hasQualityOption) return undefined;

    let series = await this.quality.findSeries(projectId, 2, "main");
    if (series.length === 0) {
      series = await this.quality.findSeries(projectId, 2);
    }
    const latest = series[0];
    if (!latest) return undefined;

    const previous = series[1];
    const deltaLines =
      previous !== undefined
        ? Math.round((latest.coverageLines - previous.coverageLines) * 10) / 10
        : undefined;

    return {
      lines: latest.coverageLines,
      statements: latest.coverageStatements,
      functions: latest.coverageFunctions,
      branches: latest.coverageBranches,
      ...(deltaLines !== undefined ? { deltaLines } : {}),
      testsTotal: latest.testsTotal,
      testsPassed: latest.testsPassed,
      testsFailed: latest.testsFailed,
      testsSkipped: latest.testsSkipped,
      branch: latest.branch,
      commitSha: latest.commitSha,
      day: latest.day,
    };
  }

  protected formatWindowLabel(window: string): string {
    return window
      .replace(/^five_hour/, "5h")
      .replace(/^seven_day/, "7d")
      .replace(/^monthly$/, "month")
      .replace(/_/g, " ")
      .trim();
  }
}
