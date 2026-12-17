import { $hook, $inject } from "alepha";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import { accounts } from "../entities/accounts.ts";
import { eventSubscriptions } from "../entities/eventSubscriptions.ts";
import { projects } from "../entities/projects.ts";
import type { ProjectEventFields } from "../schemas/projectEventFieldsSchema.ts";
import { AccountCreditService } from "./AccountCreditService.ts";
import type { HostJobSummary } from "./HostJobs.ts";
import { LoreDatabase } from "./LoreDatabase.ts";
import { ProjectEventCatalog } from "./ProjectEventCatalog.ts";
import { ProjectEvents } from "./ProjectEvents.ts";
import { SubscriptionService } from "./SubscriptionService.ts";

/**
 * Tells an account's owner it ran out of credit (#Q5163), rather than
 * leaving them to find a stuck draft pull request on GitHub.
 *
 * `account.exhausted` is a personal event (`member_id`), raised once per
 * exhaustion (`account:exhausted`, never once per failed job) for:
 *
 * - the member who added the account, in the project that holds it;
 * - the member who started the job it stopped, when someone else, in the
 *   job's project (a lent account's job runs in another project).
 *
 * It reaches them through their own subscription to it, in the inbox and
 * by email as their notification settings allow. A member with no row for it
 * gets one, in-app and email, the first time it concerns them: the event is
 * about their own account and their own run, which nobody subscribes to in
 * advance. A row they muted stays muted.
 */
export class AccountCreditEvents {
  public static readonly EVENT = "account.exhausted";

  protected readonly log = $logger();
  protected readonly catalog = $inject(ProjectEventCatalog);
  protected readonly events = $inject(ProjectEvents);
  protected readonly database = $inject(LoreDatabase);
  protected readonly subscriptions = $inject(SubscriptionService);
  protected readonly rows = $repository(eventSubscriptions);
  protected readonly accounts = $repository(accounts);
  protected readonly projects = $repository(projects);

  constructor() {
    this.catalog.register({
      name: AccountCreditEvents.EVENT,
      label: "Your agent account ran out of credit",
      badge: { tone: "warning", label: "Credits exhausted" },
      resource: "accounts",
      subject: "account",
      fields: {
        member_id: "member",
        account: "text",
        job_id: "text",
        job: "text",
        left: "text",
        retry_at: "text",
      },
      permission: "project:read",
      personal: "member_id",
      message: (it) => AccountCreditEvents.message(it),
    });
  }

  /**
   * "The agent account team-max ran out of credit", then the job it
   * stopped, what waits on it, and what to do.
   */
  public static message(fields: ProjectEventFields) {
    const text = (value: string | number | boolean | null | undefined) =>
      value === null || value === undefined ? "" : String(value);
    const left = text(fields.left);
    return {
      title: `The agent account ${text(fields.account)} ran out of credit`,
      text: [
        `It stopped ${text(fields.job)}.`,
        left
          ? `Waiting on it: ${left}.`
          : "No job starts on it until it works again.",
        `Top it up and verify it on Settings > Accounts; Lore tries it again at ${text(fields.retry_at)} and resumes what waited.`,
      ].join(" "),
    };
  }

  /**
   * What a stopped job left, from its reason: `quest #Q1 still in
   * progress and pull request #560 still a draft`.
   */
  public static leftOf(reason: string | undefined): string {
    const marker = `(${AccountCreditService.LEFT}`;
    const at = reason?.indexOf(marker) ?? -1;
    if (!reason || at < 0) return "";
    const rest = reason.slice(at + marker.length);
    const end = rest.indexOf(")");
    return (end < 0 ? rest : rest.slice(0, end)).trim();
  }

  protected readonly onExhausted = $hook({
    on: "account:exhausted",
    handler: async ({ accountId, accountName, projectId, job, exhaustion }) => {
      try {
        const account = await this.accounts.findOne({
          where: { id: { eq: accountId } },
        });
        const recipients = new Map<string, number>();
        if (account?.createdBy) recipients.set(account.createdBy, projectId);
        if (job.startedBy && !recipients.has(job.startedBy)) {
          recipients.set(job.startedBy, job.projectId);
        }
        for (const [memberId, inProject] of recipients) {
          await this.tell(inProject, memberId, {
            accountName,
            job,
            retryAt: exhaustion.retryAt,
          });
        }
      } catch (error) {
        this.log.warn("The owner of an account out of credit was not told", {
          accountId,
          error,
        });
      }
    },
  });

  protected async tell(
    projectId: number,
    memberId: string,
    about: { accountName: string; job: HostJobSummary; retryAt: string },
  ): Promise<void> {
    const project = await this.projects.findOne({
      where: { id: { eq: projectId } },
    });
    if (!project) return;
    await this.subscribe(projectId, memberId);
    const { job } = about;
    const recorded = await this.events.emit({
      projectId,
      name: AccountCreditEvents.EVENT,
      subjectId: about.accountName,
      jobId: null,
      fields: {
        project: project.title,
        title: about.accountName,
        url: `/${project.slug || `project-${project.id}`}/settings/accounts`,
        member_id: memberId,
        account: about.accountName,
        job_id: job.id,
        job: `job ${job.id.slice(0, 8)}${job.prompt ? ` (${job.prompt})` : ""}`,
        left: AccountCreditEvents.leftOf(job.reason),
        retry_at: about.retryAt,
      },
    });
    await this.database.batch(recorded.statements);
    await recorded.committed();
  }

  /**
   * The member's row for the event, in-app and email, unless one is there
   * already (a muted one included).
   */
  protected async subscribe(projectId: number, memberId: string) {
    const key = this.subscriptions.key(
      AccountCreditEvents.EVENT,
      undefined,
      `member:${memberId}`,
    );
    const existing = await this.rows.findOne({ where: { projectId, key } });
    if (existing) return;
    try {
      await this.rows.create({
        projectId,
        key,
        event: AccountCreditEvents.EVENT,
        memberId,
        channels: ["inapp", "email"],
        notMine: false,
        notMembers: false,
        createdBy: memberId,
      });
    } catch (error) {
      // Two at once: the unique key kept the first.
      if (!(await this.rows.findOne({ where: { projectId, key } }))) {
        throw error;
      }
    }
  }
}
