import {
  HourlyChecks,
  ProjectEvents,
  ProjectSecurityService,
} from "@lore/core/api";
import { formatReference, projects } from "@lore/core/schemas";
import { $inject, Alepha } from "alepha";
import { users } from "alepha/api/users";
import { $logger } from "alepha/logger";
import {
  $repository,
  DatabaseProvider,
  SqlExpressionProvider,
  sql,
} from "alepha/orm";

import {
  type Quest,
  quests,
  REMINDER_INTERVAL_MS,
} from "../entities/quests.ts";
import { QuestReminderNotifications } from "../notifications/QuestReminderNotifications.ts";
import { QuestHistoryEntries } from "./QuestHistoryEntries.ts";
import { WorkProjectEvents } from "./WorkProjectEvents.ts";

/**
 * Quest reminders, a plain feature of Plan (#Q3893), gated by its `reminder`
 * option. A check of the hourly job:
 *
 * - **One indexed query** for every quest whose `reminderNextAt` has passed,
 *   across all projects (`quests_reminders_due_idx`, led by
 *   `reminderNextAt`), at most {@link LIMIT} per tick, the rest at the next.
 *   A tick with nothing due costs that one query.
 * - Only then the projects' options: a project with Plan's `reminder`
 *   option off, or Plan off, sends nothing.
 * - **Once.** `reminderNextAt` advances by the quest's interval from the
 *   tick, never from the old due date, in the transaction that claims the
 *   reminder with a guarded `UPDATE ... WHERE`: its predicate is the due date
 *   the tick read, so a second tick finds it moved and sends nothing, and a
 *   reminder thirty days stale fires once. The quest's history gets
 *   `reminder_sent` in the same write, and `quest.reminder_due` is recorded
 *   with it, so a channel can subscribe.
 * - The assignee is told directly, in the inbox and by email as their
 *   settings say, after the batch committed. This is the one push in Plan
 *   outside a subscription, and it is not unsolicited (#Q4802): only the
 *   assignee sets a reminder on their own quest (`setQuestReminder` refuses
 *   anyone else), it is cleared when the quest changes hands, is completed
 *   or is shelved, and the assignee turns it off from the same menu. The
 *   reminder IS the request to be told.
 * - A draft is not reminded (`draftAt IS NULL`, #E178). A reminder needs an
 *   assignee, and a draft cannot be accepted, so the conjunct is the
 *   defensive half of that rule rather than a filter anything reaches today;
 *   it used to read a draft epic's ids, and a quest of a draft epic that
 *   nobody took carries `draftAt` now.
 */
export class QuestReminders {
  public static readonly LIMIT = 100;

  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();
  protected readonly checks = $inject(HourlyChecks);
  protected readonly database = $inject(DatabaseProvider);
  protected readonly events = $inject(ProjectEvents);
  protected readonly definitions = $inject(WorkProjectEvents);
  protected readonly entries = $inject(QuestHistoryEntries);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly sqlx = $inject(SqlExpressionProvider);
  protected readonly notifications = $inject(QuestReminderNotifications);
  protected readonly quests = $repository(quests);
  protected readonly projects = $repository(projects);
  protected readonly users = $repository(users);

  constructor() {
    this.checks.register({
      name: "quests.reminders",
      run: async (now) => {
        await this.run(now);
      },
    });
  }

  /**
   * The quests due at `now`, oldest due first: one query.
   */
  public async due(now: string): Promise<Quest[]> {
    return this.quests.findMany({
      where: {
        reminderNextAt: { lte: now },
        reminderInterval: { isNotNull: true },
        // The assignee's, started or not (#E196).
        acceptedBy: { isNotNull: true },
        completedAt: { isNull: true },
        shelvedAt: { isNull: true },
        draftAt: { isNull: true },
      },
      orderBy: [{ column: "reminderNextAt", direction: "asc" }],
      limit: QuestReminders.LIMIT,
    });
  }

  /**
   * Reminds every quest due at `now`. Answers how many were reminded.
   */
  public async run(now: string): Promise<number> {
    const due = await this.due(now);
    if (!due.length) return 0;
    const on = new Map<number, boolean>();
    for (const projectId of new Set(due.map((quest) => quest.projectId))) {
      const plan = (await this.security.capabilitiesOf(projectId)).plan;
      on.set(projectId, plan?.reminder === true);
    }
    let sent = 0;
    for (const quest of due) {
      if (!on.get(quest.projectId)) continue;
      if (await this.remind(quest, now)) sent++;
    }
    return sent;
  }

  protected async remind(quest: Quest, now: string): Promise<boolean> {
    const interval = quest.reminderInterval!;
    const assignee = quest.acceptedBy!;
    const next = new Date(
      new Date(now).getTime() + REMINDER_INTERVAL_MS[interval],
    ).toISOString();
    const project = await this.projects.getById(quest.projectId);
    const path = `/${project.slug || `project-${project.id}`}/quests/${quest.shortId}`;
    const claimed = await this.database.transactional(async () => {
      const updated = await this.quests.updateMany(
        {
          id: quest.id,
          reminderNextAt: { eq: quest.reminderNextAt! },
          acceptedBy: assignee,
          completedAt: { isNull: true },
        },
        {
          reminderNextAt: next,
          history: this.sqlx.jsonArrayAppend(
            sql`history`,
            this.entries.own({
              at: now,
              by: assignee,
              action: "reminder_sent",
            }),
          ) as never,
        },
        { touch: false },
      );
      if (updated.length === 0) return false;
      await this.events.emit({
        projectId: quest.projectId,
        name: "quest.reminder_due",
        subjectId: quest.shortId,
        fields: {
          project: project.title,
          title: quest.title,
          quest_id: quest.id,
          shortId: quest.shortId,
          area: quest.area,
          assignee_id: assignee,
          url: path,
        },
      });
      return true;
    });
    if (!claimed) return false;
    const account = await this.users.findById(assignee);
    if (!account?.enabled) return true;
    const variables = {
      projectTitle: project.title,
      reference: formatReference("quest", quest.shortId),
      title: quest.title,
      href: path,
      url: `${String(this.alepha.env.PUBLIC_URL ?? "")}${path}`,
      scope: `project:${project.id}`,
    };
    const lang = this.notifications.lang;
    await this.notifications.inbox.push({
      contact: `lore-user:${account.id}`,
      lang,
      variables,
    });
    if (account.email)
      await this.notifications.email.push({
        contact: account.email,
        lang,
        variables,
      });
    return true;
  }
}
