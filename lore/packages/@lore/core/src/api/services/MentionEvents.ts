import { $hook, $inject, Alepha } from "alepha";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import { eventSubscriptions } from "../entities/eventSubscriptions.ts";
import { projects } from "../entities/projects.ts";
import type { ProjectEventFields } from "../schemas/projectEventFieldsSchema.ts";
import type { SubscriptionChannel } from "../schemas/subscriptionChannelSchema.ts";
import { ProjectEventCatalog } from "./ProjectEventCatalog.ts";
import { ProjectEvents } from "./ProjectEvents.ts";
import { SubscriptionService } from "./SubscriptionService.ts";
import { UserBlockService } from "./UserBlockService.ts";

/**
 * One mention, as the comment and chat paths resolved it.
 */
export interface MentionEventInput {
  projectId: number;
  projectTitle: string;
  /**
   * The member named.
   */
  memberId: string;
  /**
   * Who wrote the text, when a person did; an agent writes as its key's
   * owner, so this is the owner then.
   */
  authorId?: string;
  /**
   * The name the message gives the writer: the author's, or an agent's own
   * name (empty when it gave none).
   */
  authorName: string;
  agent: boolean;
  /**
   * `#Q402`, `#P120`, `Error 42`, `#general`.
   */
  reference: string;
  title: string;
  /**
   * Where the message goes, relative to the app root.
   */
  href: string;
  excerpt: string;
  /**
   * Set by work deferred past its request (a chat mention after its grace):
   * the event names no host job.
   */
  deferred?: boolean;
}

/**
 * The `mention` project event (#Q4802): `@name` in a comment or a chat
 * message tells the member named through their own subscription, never
 * through a direct push.
 *
 * - **Personal.** The event names its member (`member_id`), and only that
 *   member's own row delivers it: a channel or another member cannot be
 *   subscribed to it, no prompt starts on it, and `event_list` lists none.
 *   A private room's mention never leaves the room's audience.
 * - **A default row, in the inbox and on the phone.** A member who joins a
 *   project (an invitation accepted, a project created, an administrator
 *   joining) gets one `mention` row with {@link DEFAULT_CHANNELS}, never
 *   `email`; a migration wrote the same row for every member before this.
 *   A member with no phone signed in is sent no push. It is an ordinary
 *   row: the member deletes it, mutes it or changes its ways. A deleted row stays
 *   deleted while they stay a member: only joining writes one.
 */
export class MentionEvents {
  public static readonly EVENT = "mention";

  /**
   * How a mention, or a direct message, reaches a member who chose nothing
   * (#Q6134): somebody who installs the app expects it on their phone, in
   * every project they are in.
   */
  public static readonly DEFAULT_CHANNELS: readonly SubscriptionChannel[] = [
    "inapp",
    "push",
  ];

  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();
  protected readonly catalog = $inject(ProjectEventCatalog);
  protected readonly events = $inject(ProjectEvents);
  protected readonly subscriptions = $inject(SubscriptionService);
  protected readonly blocks = $inject(UserBlockService);
  protected readonly rows = $repository(eventSubscriptions);
  protected readonly projects = $repository(projects);

  constructor() {
    this.catalog.register({
      name: MentionEvents.EVENT,
      label: "You are mentioned",
      resource: "mentions",
      subject: "mention",
      fields: {
        member_id: "member",
        author_id: "member",
        author: "text",
        agent: "boolean",
        reference: "text",
        excerpt: "text",
      },
      permission: "project:read",
      personal: "member_id",
      message: (it) => this.message(it),
    });
  }

  /**
   * An accepted invitation is how a member joins a project: their mention
   * row is written with the membership.
   */
  protected readonly onInvitationAccepted = $hook({
    on: "organization:invitation:accepted",
    handler: async ({ invitation, acceptedBy }) => {
      const project = await this.projects.findOne({
        where: { organizationId: { eq: invitation.organizationId } },
      });
      if (!project) return;
      await this.subscribe(project.id, acceptedBy.id);
    },
  });

  /**
   * Writes a joining member's default mention row, unless one is there
   * already. Never throws: a join must not fail on it.
   */
  public async subscribe(projectId: number, memberId: string): Promise<void> {
    const key = this.subscriptions.key(
      MentionEvents.EVENT,
      undefined,
      `member:${memberId}`,
    );
    try {
      const existing = await this.rows.findOne({ where: { projectId, key } });
      if (existing) return;
      await this.rows.create({
        projectId,
        key,
        event: MentionEvents.EVENT,
        memberId,
        channels: [...MentionEvents.DEFAULT_CHANNELS],
        notMine: false,
        notMembers: false,
        createdBy: memberId,
      });
    } catch (error) {
      if (this.rows.provider.inTransaction) {
        // Inside an open transaction, swallowing a failed SQL statement leaves
        // Postgres in 25P02; propagate so the transaction rolls back cleanly.
        throw error;
      }
      this.log.warn("Could not write a member's mention subscription", {
        projectId,
        memberId,
        error,
      });
    }
  }

  /**
   * Records one mention, and its delivery job when the member's own row
   * asks for it. Nothing at all when they blocked who wrote it (#Q6166), an
   * agent's text counting as its key owner's.
   */
  public async emit(input: MentionEventInput): Promise<void> {
    if (
      input.authorId &&
      (await this.blocks.hasBlocked(input.memberId, input.authorId))
    ) {
      return;
    }
    await this.events.emit({
      projectId: input.projectId,
      name: MentionEvents.EVENT,
      subjectId: input.reference,
      ...(input.authorId ? { actorId: input.authorId } : {}),
      ...(input.deferred ? { jobId: null } : {}),
      fields: {
        project: input.projectTitle,
        title: input.title,
        url: input.href,
        member_id: input.memberId,
        author_id: input.authorId ?? null,
        author: input.authorName,
        agent: input.agent,
        reference: input.reference,
        excerpt: input.excerpt,
      },
    });
  }

  /**
   * "Ada mentioned you in #Q402", the excerpt beneath (the subject's title
   * when the excerpt is empty). An agent that gave no name is "An agent".
   */
  protected message(fields: ProjectEventFields) {
    const text = (value: string | number | boolean | null | undefined) =>
      value === null || value === undefined ? "" : String(value);
    const writer =
      text(fields.author) || (fields.agent ? "An agent" : "Someone");
    return {
      title: `${writer} mentioned you in ${text(fields.reference)}`,
      text: text(fields.excerpt) || text(fields.title),
    };
  }
}
