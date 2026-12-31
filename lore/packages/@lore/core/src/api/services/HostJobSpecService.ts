import { $inject, Alepha } from "alepha";
import { $repository } from "alepha/orm";
import { BadRequestError } from "alepha/server";

import { type HostJob, hostJobs } from "../entities/hostJobs.ts";
import { machines } from "../entities/machines.ts";
import { projects } from "../entities/projects.ts";
import {
  AGENT_IDS,
  agentSpecOf,
  DEFAULT_AGENT,
  modelBelongsTo,
} from "../schemas/agentRegistry.ts";
import { BayUpgrade } from "../schemas/BayUpgrade.ts";
import {
  isGitHubRepository,
  jobRepositoryOf,
} from "../schemas/jobRepository.ts";
import { AccountCreditService } from "./AccountCreditService.ts";
import { AccountQuotaService } from "./AccountQuotaService.ts";
import { AccountService } from "./AccountService.ts";
import { AgentAccountService } from "./AgentAccountService.ts";
import {
  AgentJobGitHub,
  type AgentJobGitHubCredential,
} from "./AgentJobGitHub.ts";
import { BestEffort } from "./BestEffort.ts";
import {
  type CodeForgeGitToken,
  CodeForgeRegistry,
} from "./CodeForgeRegistry.ts";
import { HostJobs } from "./HostJobs.ts";
import {
  HostJobStateService,
  type MachineRunners,
} from "./HostJobStateService.ts";
import { RunKeyService } from "./RunKeyService.ts";

/**
 * Execution spec & git/agent credential resolution for host jobs (#Q5470):
 * builds the `jobSpec` pulled by Bay, validates agent accounts and models at
 * dispatch time, resolves source repositories, and renews forge git tokens.
 */
export class HostJobSpecService {
  /**
   * The agent CLI of a job that names none.
   */
  public static readonly DEFAULT_AGENT = DEFAULT_AGENT;

  /**
   * The workspace of an agent job that names none.
   */
  public static readonly DEFAULT_WORKSPACE = "default";

  /**
   * Minimum Bay release that supports non-GitHub forge credentials
   * (`github.provider` / `host` / `username`, #Q4971, #Q5378, #Q5721).
   */
  public static readonly MIN_BAY_OTHER_FORGE_VERSION = "1.3.0";

  /**
   * Whether a Bay machine reporting `bayVersion` supports non-GitHub forge
   * credentials (`>= 1.3.0`, post-1.3.0 git-describe builds, or local `"dev"`
   * builds, #Q5721).
   */
  public static supportsOtherForge(bayVersion: string | undefined): boolean {
    return HostJobSpecService.bayAtLeast(
      bayVersion,
      HostJobSpecService.MIN_BAY_OTHER_FORGE_VERSION,
    );
  }

  /**
   * Minimum Bay release that takes `source.disposable` (#Q5748). An older
   * Bay refuses a source field it does not know, so Lore leaves it out.
   */
  public static readonly MIN_BAY_DISPOSABLE_SOURCE_VERSION = "1.4.0";

  /**
   * Minimum Bay release that takes `source.setup` (#Q5851): it runs the
   * default branch's `lore.json` `setup` in the job's workspace before the
   * agent starts. An older Bay refuses the field, so Lore leaves it out.
   */
  public static readonly MIN_BAY_SETUP_VERSION = "1.5.0";

  /**
   * Minimum Bay release that takes `runKey` (#Q5852) and hands it to the
   * agent as `LORE_API_KEY`. An older Bay refuses a spec field it does not
   * know, so Lore leaves it out.
   */
  public static readonly MIN_BAY_RUN_KEY_VERSION = "1.5.0";

  /**
   * Minimum Bay release that runs a chat with a write source (#Q6476) and
   * cleans up its worktree (#Q6478). An older Bay refuses the spec, or would
   * keep the worktree forever, so Lore refuses the job.
   */
  public static readonly MIN_BAY_CHAT_WRITE_VERSION = "1.8.0";

  /**
   * Whether a Bay machine reporting `bayVersion` is at least `min`: a
   * release, a git-describe build after it, or a local `"dev"` build.
   */
  public static bayAtLeast(
    bayVersion: string | undefined,
    min: string,
  ): boolean {
    if (!bayVersion) return false;
    const cmp = BayUpgrade.compare(bayVersion, min);
    if (cmp !== undefined) return cmp >= 0;
    const base = BayUpgrade.targetOf(bayVersion);
    if (base) return (BayUpgrade.compare(base, min) ?? -1) >= 0;
    return bayVersion === "dev";
  }

  /**
   * What a job with no agent account says on a host that needs one.
   */
  public static readonly NO_AGENT_ACCOUNT =
    "No agent account selected: add one in Settings > Accounts, or run `lore account create <name> --provider claude` (or `--provider copilot`)";

  protected readonly jobs = $repository(hostJobs);
  protected readonly projects = $repository(projects);
  protected readonly machines = $repository(machines);
  protected readonly port = $inject(HostJobs);
  protected readonly credit = $inject(AccountCreditService);
  protected readonly bestEffort = $inject(BestEffort);
  protected readonly alepha = $inject(Alepha);
  protected readonly github = $inject(AgentJobGitHub);
  protected readonly accounts = $inject(AccountService);
  protected readonly agentAccounts = $inject(AgentAccountService);
  protected readonly quota = $inject(AccountQuotaService);
  protected readonly state = $inject(HostJobStateService);

  /**
   * The spec the machine pulls for a job-run, Bay's `jobSpec`, built when
   * it is pulled: the job key is minted now and exists nowhere else, and
   * the MCP URL is on the origin the machine asked on, which is the Lore it
   * is connected to (Bay refuses any URL off that origin).
   */
  public async spec(
    job: HostJob,
    origin: string,
  ): Promise<Record<string, unknown>> {
    const builder = this.port.specBuilder(job.kind);
    if (builder) {
      return await builder(this.state.summary(job), origin);
    }
    const input = job.input;
    const agent = {
      agent: input.agent ?? HostJobSpecService.DEFAULT_AGENT,
      ...(input.model ? { model: input.model } : {}),
    };
    // Read the project row once here (#Q5431) so sourceSpecOf, GitHub
    // detection, and projectDirNameOf share it instead of hitting `projects`
    // three times.
    const [agentAccount, project] = await Promise.all([
      this.agentAccountFor(job),
      this.projects.findOne({ where: { id: { eq: job.projectId } } }),
    ]);
    const source = this.sourceSpecOf(
      job,
      project,
      origin,
      job.input.source?.disposable
        ? await this.disposableSourceTaken(job)
        : false,
      await this.setupOf(job, project),
    );
    const [key, github, runKey] = await Promise.all([
      input.key
        ? this.port.mintKey(this.state.summary(job), input.key)
        : undefined,
      source ? this.forgeCredentialFor(job, project) : undefined,
      this.runKeyFor(job),
    ]);
    return {
      kind: job.kind,
      ...agent,
      ...(agentAccount ? { agentAccount } : {}),
      project: this.projectDirNameOf(job.projectId, project),
      workspace: input.workspace ?? HostJobSpecService.DEFAULT_WORKSPACE,
      ...(source ? { source } : {}),
      ...(input.output ? { output: input.output } : {}),
      ...(input.session ? { session: input.session } : {}),
      ...(key ? { key } : {}),
      ...(runKey ? { runKey } : {}),
      mcpUrl: `${origin}/mcp`,
      prompt: input.prompt ?? "",
      timeoutSeconds: input.timeoutSeconds,
      ...(input.idleSeconds ? { idleSeconds: input.idleSeconds } : {}),
      ...(github ? { github } : {}),
      lane: this.state.lane(job),
    };
  }

  /**
   * The agent account of a job's spec (#Q4636): its variable and value, on a
   * host whose Bay announces agent accounts.
   */
  protected async agentAccountFor(
    job: HostJob,
  ): Promise<{ env: string; value: string } | undefined> {
    const ref = job.input.agentAccount;
    if (!ref) return undefined;
    const agent = job.input.agent ?? HostJobSpecService.DEFAULT_AGENT;
    const spec = agentSpecOf(agent);
    if (spec?.hostOnly) {
      throw new BadRequestError(
        `${spec.name} signs in on the host and takes no agent account`,
      );
    }
    const refusal = await this.agentAccounts.refusalFor(job.projectId, ref);
    if (refusal) throw new BadRequestError(refusal);
    const account = await this.agentAccounts.get(ref.id);
    const mismatch = this.agentMismatch(account, agent);
    if (mismatch) throw new BadRequestError(mismatch);
    await this.bestEffort.run("agent account last use", () =>
      this.agentAccounts.touch(account.id),
    );
    return this.agentAccounts.credentialOf(account);
  }

  /**
   * Why a queued agent job cannot start (#Q4636, #Q4878, #Q5721), checked as
   * it is dispatched so the refusal is a failed job its prompt's history shows.
   * The job's own refusal first (its account), then the machine's.
   */
  public async refusalOf(
    runners: MachineRunners | undefined,
    job: HostJob,
    machine?: {
      version?: string | null;
      slug?: string;
      label?: string | null;
    },
  ): Promise<string | undefined> {
    return (
      (await this.jobRefusalOf(job)) ??
      (await this.machineRefusalOf(runners, job, machine))
    );
  }

  /**
   * Why a job cannot run whatever the machine (#E274): its account is
   * revoked, not usable here, rate limited, out of credit or of another
   * agent, it has no account, or its agent is unknown. Such a job fails
   * when its turn comes: read as "no machine fits", it would wait forever.
   */
  public async jobRefusalOf(
    job: Pick<HostJob, "kind" | "input" | "projectId">,
  ): Promise<string | undefined> {
    if (job.kind !== "agent") return undefined;
    const ref = job.input.agentAccount;
    const agent = job.input.agent ?? HostJobSpecService.DEFAULT_AGENT;
    const spec = agentSpecOf(agent);
    const isHostLogin = Boolean(spec?.hostOnly || job.input.hostLogin);
    // A model of another agent CLI fails on every machine: the job's own
    // refusal, never a reason to wait for one.
    if (
      job.input.model &&
      HostJobSpecService.otherAgentsModel(agent, job.input.model)
    ) {
      return HostJobSpecService.notItsModel(agent, job.input.model, ref);
    }
    if (ref) {
      if (spec?.hostOnly) {
        return `${spec.name} signs in on the host and takes no agent account`;
      }
      // One read of the row for the four (#Q5995, #Q6627): an `AgentAccount`
      // holds neither its quota nor its exhaustion.
      const { refusal, account } = await this.agentAccounts.checkFor(
        job.projectId,
        ref,
      );
      if (refusal || !account) return refusal;
      const limited = await this.quota.limitedRefusal(ref, account);
      if (limited) return limited;
      const empty = await this.credit.refusal(ref, account);
      if (empty) return empty;
      return this.agentMismatch(
        { name: account.name, agent: account.provider },
        agent,
      );
    }
    if (isHostLogin) {
      return spec ? undefined : `Unknown agent "${agent}"`;
    }
    return HostJobSpecService.NO_AGENT_ACCOUNT;
  }

  /**
   * Why this machine cannot run a job (#E274): its agent missing or signed
   * out there, a model it does not have, its Bay too old, or
   * `HostJobs.machineRefusal`. Another machine may.
   *
   * With `strict`, an agent CLI the machine does not report answers too,
   * for a job signed in with an account: the queue's fit, where the job was
   * never sent to that machine by name.
   */
  public async machineRefusalOf(
    runners: MachineRunners | undefined,
    job: Pick<HostJob, "kind" | "input" | "projectId">,
    machine?: {
      version?: string | null;
      slug?: string;
      label?: string | null;
    },
    options?: { strict?: boolean },
  ): Promise<string | undefined> {
    if (job.kind !== "agent") {
      return machine && this.port.machineRefusal(job.kind, machine);
    }
    const tools = runners?.tools;
    const ref = job.input.agentAccount;
    const agent = job.input.agent ?? HostJobSpecService.DEFAULT_AGENT;
    const spec = agentSpecOf(agent);
    const isHostLogin = Boolean(spec?.hostOnly || job.input.hostLogin);
    const name = spec?.name ?? agent;
    if (tools && (isHostLogin || (ref && options?.strict))) {
      const tool = tools.find((it) => it.kind === "agent" && it.name === agent);
      if (!tool || !tool.found || tool.error) {
        return tool?.error
          ? `${name} is not available on this machine: ${tool.error}`
          : `${name} is not installed on this machine`;
      }
      if (isHostLogin && tool.signedIn === false) {
        const cmd = spec?.signInCommand ?? agent;
        return `${name} is signed out on this machine: run ${cmd}`;
      }
    }
    const hostModels = tools?.find(
      (it) => it.kind === "agent" && it.name === agent,
    )?.models;
    if (
      job.input.model &&
      !HostJobSpecService.otherAgentsModel(agent, job.input.model) &&
      !modelBelongsTo(agent, job.input.model, hostModels)
    ) {
      return HostJobSpecService.notItsModel(agent, job.input.model, ref);
    }
    const sourceMode = job.input.source?.mode;
    if (
      machine &&
      sourceMode === "write" &&
      this.state.lane(job) === "chat" &&
      !HostJobSpecService.bayAtLeast(
        machine.version ?? undefined,
        HostJobSpecService.MIN_BAY_CHAT_WRITE_VERSION,
      )
    ) {
      return HostJobSpecService.tooOld(
        machine,
        "read-write bot sessions",
        HostJobSpecService.MIN_BAY_CHAT_WRITE_VERSION,
      );
    }
    if (
      machine &&
      (sourceMode === "read" || sourceMode === "write") &&
      !HostJobSpecService.supportsOtherForge(machine.version ?? undefined) &&
      (await this.github.onOtherForge(job.projectId))
    ) {
      return HostJobSpecService.tooOld(
        machine,
        "non-GitHub forge credentials",
        HostJobSpecService.MIN_BAY_OTHER_FORGE_VERSION,
      );
    }
    return undefined;
  }

  /**
   * Whether `model` is another agent CLI's and not `agent`'s, by the models
   * Lore knows: a refusal of the job, whatever machine takes it (#E274).
   */
  public static otherAgentsModel(agent: string, model: string): boolean {
    return (
      !modelBelongsTo(agent, model) &&
      AGENT_IDS.some((other) => other !== agent && modelBelongsTo(other, model))
    );
  }

  /**
   * What a job says when its model is not its agent's.
   */
  public static notItsModel(
    agent: string,
    model: string,
    ref?: { name: string },
  ): string {
    return `The model ${model} is not a ${agent} model, and ${ref ? `the account ${ref.name}` : "this job"} runs ${agent}: pick one of its models, or none for its default`;
  }

  /**
   * What a job says on a machine whose Bay is too old for it.
   */
  public static tooOld(
    machine: { version?: string | null; slug?: string; label?: string | null },
    what: string,
    min: string,
  ): string {
    const name = machine.label || machine.slug || "this machine";
    return `Machine "${name}" runs Bay ${machine.version || "unknown"}, which does not support ${what} (requires Bay >= ${min}): upgrade the machine`;
  }

  /**
   * Why an account cannot sign in a job's agent CLI (#Q4648).
   */
  protected agentMismatch(
    account: { name: string; agent: string },
    agent: string,
  ): string | undefined {
    if (account.agent === agent) return undefined;
    return `The agent account "${account.name}" signs in ${account.agent}, and this job runs ${agent}: pick a ${agent} account`;
  }

  /**
   * The GitHub credential of a job's spec, and the record of which one the
   * job runs with (`input.credential`, Lore's alone).
   */
  protected async githubFor(
    job: HostJob,
  ): Promise<AgentJobGitHubCredential | undefined> {
    const github = await this.github.forgeCredentialFor(job);
    const credential = github ? "app" : "host";
    if (job.input.credential !== credential) {
      await this.bestEffort.run("job credential", () =>
        this.jobs.updateById(job.id, {
          input: { ...job.input, credential },
        }),
      );
    }
    return github;
  }

  /**
   * A fresh forge-neutral token for a running job (`/git-token`, #Q4970).
   */
  public async renewGitToken(
    job: HostJob,
  ): Promise<CodeForgeGitToken | undefined> {
    if (job.status !== "running" || job.input.credential !== "app") {
      return undefined;
    }
    return await this.github.gitTokenFor(job);
  }

  /**
   * A job's `source` as Bay reads it (#E173).
   */
  protected sourceSpecOf(
    job: HostJob,
    project:
      | { repositoryUrl?: string | null; repositoryProvider?: string | null }
      | undefined,
    origin?: string,
    disposable = false,
    setup?: string,
  ): Record<string, unknown> | undefined {
    const source = job.input.source;
    if (!source || source.mode === "none") return undefined;
    // Any git remote since #Q4644, as the project names it: GitHub's in
    // its canonical form, anything else as typed, plus same-origin `http://`
    // for Lore Git in local E2E (#Q5378).
    const remote = jobRepositoryOf(project?.repositoryUrl, {
      provider: project?.repositoryProvider,
      origin,
    });
    const repository = remote ? (this.localRepository() ?? remote) : undefined;
    return {
      mode: source.mode,
      ...(repository ? { repository } : {}),
      ...(source.ref ? { ref: source.ref } : {}),
      ...(source.branch ? { branch: source.branch } : {}),
      ...(source.resume ? { resume: true } : {}),
      ...(disposable && source.disposable ? { disposable: true } : {}),
      ...(setup ? { setup } : {}),
    };
  }

  /**
   * The project's `setup` (#Q5851), for a job with a checkout of a
   * Lore-hosted repository on a Bay that takes it: the default branch's
   * `lore.json`, else the install of the lockfile the job checks out
   * (#Q6183). Put in the spec: Bay reads neither from the checkout.
   */
  protected async setupOf(
    job: HostJob,
    project: { repositoryProvider?: string | null } | undefined,
  ): Promise<string | undefined> {
    const source = job.input.source;
    if (source?.mode !== "read" && source?.mode !== "write") return undefined;
    // A chat that reads code installs nothing; one that writes works in a
    // worktree like a prompt's (#Q6491).
    if (
      source.mode === "read" &&
      (job.input.key?.chatSessionId || this.state.lane(job) === "chat")
    ) {
      return undefined;
    }
    if (project?.repositoryProvider !== "lore") return undefined;
    const forge = this.alepha.inject(CodeForgeRegistry).get("lore");
    if (!forge?.projectConfig) return undefined;
    const config = await forge
      .projectConfig(
        job.projectId,
        // The work branch once it exists, else what it starts from.
        [source.branch, source.ref].filter((it) => it !== undefined),
      )
      .catch(() => undefined);
    if (!config?.setup) return undefined;
    if (!job.machineId) return undefined;
    const machine = await this.machines.findOne({
      where: { id: { eq: job.machineId } },
    });
    return HostJobSpecService.bayAtLeast(
      machine?.version ?? undefined,
      HostJobSpecService.MIN_BAY_SETUP_VERSION,
    )
      ? config.setup
      : undefined;
  }

  /**
   * Whether the machine a job runs on takes `source.disposable` (#Q5748):
   * without it, the landing run is dispatched as before, resumed only.
   */
  protected async disposableSourceTaken(job: HostJob): Promise<boolean> {
    if (!job.machineId) return false;
    const machine = await this.machines.findOne({
      where: { id: { eq: job.machineId } },
    });
    return HostJobSpecService.bayAtLeast(
      machine?.version ?? undefined,
      HostJobSpecService.MIN_BAY_DISPOSABLE_SOURCE_VERSION,
    );
  }

  /**
   * The run key of a prompt run (#Q5852): an agent job holding a job key,
   * outside a chat, on a Bay that hands it to the agent. Its `lore` CLI then
   * reaches the job's project with no login on the machine. Revoked with
   * the job key when the job ends.
   */
  protected async runKeyFor(job: HostJob): Promise<string | undefined> {
    if (job.kind !== "agent" || !job.input.key) return undefined;
    if (job.input.key.chatSessionId || this.state.lane(job) === "chat") {
      return undefined;
    }
    if (!job.machineId) return undefined;
    const machine = await this.machines.findOne({
      where: { id: { eq: job.machineId } },
    });
    if (
      !HostJobSpecService.bayAtLeast(
        machine?.version ?? undefined,
        HostJobSpecService.MIN_BAY_RUN_KEY_VERSION,
      )
    ) {
      return undefined;
    }
    return this.alepha.inject(RunKeyService).mint(this.state.summary(job));
  }

  /**
   * Whether the project's repository is on GitHub, where a job token and pull
   * request refs exist (#Q4644).
   */
  protected isGitHubProject(
    project: { repositoryUrl?: string | null } | undefined,
  ): boolean {
    const remote = jobRepositoryOf(project?.repositoryUrl);
    return remote !== undefined && isGitHubRepository(remote);
  }

  /**
   * Resolves the forge credential for a job with code: GitHub when the
   * project's remote is on GitHub, or another connected forge (e.g. GitLab).
   */
  protected async forgeCredentialFor(
    job: HostJob,
    project: { repositoryUrl?: string | null } | undefined,
  ): Promise<AgentJobGitHubCredential | undefined> {
    if (
      !this.isGitHubProject(project) &&
      !(await this.github.onOtherForge(job.projectId))
    ) {
      return undefined;
    }
    return await this.githubFor(job);
  }

  /**
   * The local repository a spec names in place of the project's GitHub one
   * (`JOBS_DEV_REPOSITORY_PATH`, #Q4640).
   */
  protected localRepository(): string | undefined {
    const path = this.alepha.env.JOBS_DEV_REPOSITORY_PATH;
    return typeof path === "string" && path.startsWith("/") ? path : undefined;
  }

  /**
   * The directory a project's workspaces live under on a host: its slug,
   * or its id when it has none (Bay takes `[a-z0-9][a-z0-9_-]*`).
   */
  public async projectDirName(projectId: number): Promise<string> {
    const project = await this.projects.findOne({
      where: { id: { eq: projectId } },
    });
    return this.projectDirNameOf(projectId, project);
  }

  protected projectDirNameOf(
    projectId: number,
    project: { slug?: string | null } | undefined,
  ): string {
    const slug = project?.slug ?? "";
    return /^[a-z0-9][a-z0-9_-]{0,62}$/.test(slug) ? slug : String(projectId);
  }
}
