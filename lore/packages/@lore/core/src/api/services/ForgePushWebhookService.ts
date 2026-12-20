import { $hook, $inject } from "alepha";
import { $repository } from "alepha/orm";

import type { ProjectRepository } from "../entities/projectRepositories.ts";
import { projects } from "../entities/projects.ts";
import { GitHubText } from "./GitHubText.ts";
import {
  type GitHubWebhookContext,
  GitHubWebhookHandlers,
} from "./GitHubWebhookHandlers.ts";
import { ProjectEventCatalog } from "./ProjectEventCatalog.ts";
import { ProjectEvents } from "./ProjectEvents.ts";

/**
 * A push to a connected repository, for the commit trail (#Q4367).
 */
export interface PushChange {
  connection: ProjectRepository;
  ref: string;
  commits: Array<{ sha: string; message: string }>;
}

/**
 * A workflow run that ended, for `workflow_run.failed` (#Q4368).
 */
export interface WorkflowRunChange {
  connection: ProjectRepository;
  id: number;
  name: string;
  conclusion: string;
  branch: string;
  url: string;
  headSha: string;
}

/**
 * The forge deliveries Lore still reads once pull requests are gone (#E246):
 * pushes and ended workflow runs.
 *
 * - **Push**: GitHub's `push` (registered here) and GitLab's `Push Hook`
 *   ({@link pushed}) reach the listeners a package registers with
 *   {@link onPush}: Plan's commit trail, which also tells
 *   `CommitReferenceRegistry` which quests landed on the default branch.
 * - **Workflow run**: GitHub's completed `workflow_run` and Lore CI's ended
 *   runs ({@link notifyWorkflowRun}) reach the {@link onWorkflowRun}
 *   listeners, and raise `workflow_run.failed` when a run on the default
 *   branch failed.
 *
 * `pull_request`, `pull_request_review`, `status`, `check_suite` and
 * `check_run` have no handler: their deliveries are stored and dropped.
 */
export class ForgePushWebhookService {
  /**
   * The conclusions that make a run failed.
   */
  public static readonly FAILING = [
    "failure",
    "timed_out",
    "cancelled",
    "action_required",
  ];

  protected readonly handlers = $inject(GitHubWebhookHandlers);
  protected readonly text = $inject(GitHubText);
  protected readonly catalog = $inject(ProjectEventCatalog);
  protected readonly projectEvents = $inject(ProjectEvents);
  protected readonly projects = $repository(projects);
  protected readonly pushListeners: Array<
    (change: PushChange) => Promise<void>
  > = [];
  protected readonly workflowListeners: Array<
    (change: WorkflowRunChange) => Promise<void>
  > = [];

  constructor() {
    this.catalog.register({
      name: "workflow_run.failed",
      label: "Workflow run failed on the default branch",
      badge: { tone: "error", label: "Workflow failed" },
      resource: "quests",
      subject: "workflow_run",
      fields: {
        workflow: "text",
        branch: "text",
        conclusion: "text",
        run_url: "text",
        head_sha: "text",
      },
      needs: { capability: "plan" },
      requires: "code",
      permission: "quest:read",
      message: (it) => ({
        title: `Workflow failed on ${this.textOf(it.branch)}: ${this.textOf(it.workflow)}`,
        text: `It ended ${this.textOf(it.conclusion)}.`,
      }),
    });
  }

  protected readonly onStart = $hook({
    on: "start",
    handler: () => {
      this.handlers.register("push", (context) => this.push(context));
      this.handlers.register("workflow_run", (context) =>
        this.workflowRun(context),
      );
      this.onWorkflowRun((run) => this.workflowFailed(run));
    },
  });

  onPush(listener: (change: PushChange) => Promise<void>): void {
    this.pushListeners.push(listener);
  }

  onWorkflowRun(listener: (change: WorkflowRunChange) => Promise<void>): void {
    this.workflowListeners.push(listener);
  }

  /**
   * A push another forge delivered (GitLab's `Push Hook`, #Q4971) or Lore
   * Git received, told to the same listeners as GitHub's.
   */
  async pushed(change: PushChange): Promise<void> {
    for (const listener of this.pushListeners) await listener(change);
  }

  /**
   * A completed workflow run or Lore CI run (#Q5505), told to the listeners.
   */
  async notifyWorkflowRun(change: WorkflowRunChange): Promise<void> {
    for (const listener of this.workflowListeners) await listener(change);
  }

  protected async push(context: GitHubWebhookContext): Promise<void> {
    if (!context.connection) return;
    const ref = this.text.text(context.payload.ref, 255) ?? "";
    const raw = Array.isArray(context.payload.commits)
      ? context.payload.commits.slice(0, 100)
      : [];
    const commits = raw.flatMap((it) => {
      const commit = this.text.object(it);
      const sha = this.text.text(commit?.id, 40);
      return sha && /^[0-9a-f]{7,40}$/i.test(sha)
        ? [{ sha, message: this.text.text(commit?.message, 2_000) ?? "" }]
        : [];
    });
    await this.pushed({ connection: context.connection, ref, commits });
  }

  protected async workflowRun(context: GitHubWebhookContext): Promise<void> {
    const run = this.text.object(context.payload.workflow_run);
    if (!run || !context.connection || context.action !== "completed") return;
    // A fork's run names its own branch, which may be called `main`.
    const headRepo = this.text.integer(
      this.text.object(run.head_repository)?.id,
    );
    if (
      headRepo !== undefined &&
      headRepo !== context.connection.repositoryId
    ) {
      return;
    }
    const id = this.text.integer(run.id);
    if (id === undefined) return;
    await this.notifyWorkflowRun({
      connection: context.connection,
      id,
      name: this.text.text(run.name, 200) ?? `run ${id}`,
      conclusion: this.text.text(run.conclusion, 20) ?? "",
      branch: this.text.text(run.head_branch, 255) ?? "",
      url: this.text.text(run.html_url, 500) ?? "",
      headSha: this.text.text(run.head_sha, 64) ?? "",
    });
  }

  /**
   * `workflow_run.failed`: a run on the default branch that ended failed.
   */
  protected async workflowFailed(run: WorkflowRunChange): Promise<void> {
    if (run.branch !== run.connection.defaultBranch) return;
    if (!ForgePushWebhookService.FAILING.includes(run.conclusion)) return;
    const project = await this.projects.getById(run.connection.projectId);
    await this.projectEvents.emit({
      projectId: project.id,
      name: "workflow_run.failed",
      subjectId: run.id,
      jobId: null,
      fields: {
        project: project.title,
        title: run.name,
        workflow: run.name,
        branch: run.branch,
        conclusion: run.conclusion,
        run_url: run.url,
        head_sha: run.headSha,
        url: `/${project.slug || `project-${project.id}`}`,
      },
    });
  }

  protected textOf(value: unknown): string {
    if (typeof value === "string") return value;
    if (typeof value === "number" || typeof value === "boolean") {
      return String(value);
    }
    return "";
  }
}
