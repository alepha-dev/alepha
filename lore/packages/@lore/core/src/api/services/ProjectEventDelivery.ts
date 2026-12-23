import { $inject, Alepha } from "alepha";
import { JobProvider } from "alepha/api/jobs";
import { users } from "alepha/api/users";
import { WebhookEndpointService, WebhookOutbox } from "alepha/api/webhooks";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import { eventSubscriptions } from "../entities/eventSubscriptions.ts";
import { notificationChannels } from "../entities/notificationChannels.ts";
import type { ProjectEvent } from "../entities/projectEvents.ts";
import { projects } from "../entities/projects.ts";
import { ProjectEventNotifications } from "../notifications/ProjectEventNotifications.ts";
import type { SubscriptionChannel } from "../schemas/subscriptionChannelSchema.ts";
import { BotSignatures } from "./BotSignatures.ts";
import { ChannelRoomRegistry } from "./ChannelRoomRegistry.ts";
import { ProjectChannelService } from "./ProjectChannelService.ts";
import { ProjectEventCatalog } from "./ProjectEventCatalog.ts";
import { ProjectEventListeners } from "./ProjectEventListeners.ts";
import { ProjectRecipients } from "./ProjectRecipients.ts";

/**
 * Delivers a project event to its subscribers (#Q3890, #Q5332).
 *
 * - **One job per event, pushed inside the event's transaction.** `enqueue`
 *   calls `JobProvider.push` inside the caller's open transaction so the
 *   `job_executions` row commits or rolls back with the event, and dispatch
 *   runs after commit via `DatabaseProvider.afterCommit` (#Q3357); a lost
 *   dispatch is recovered by the framework's `*\/5` job sweep.
 * - **No subscriber, no job.** `enqueue` reads whether the project has an
 *   unmuted subscription to the event (or an automation listener) first.
 *   Nobody is told outside a subscription (#Q4802): a personal event (a
 *   mention) goes to its member's own row only.
 * - **Once per recipient, except at a crash.** `deliver` runs one memoised
 *   step per subscription and channel: a replayed job sends nothing again;
 *   a handler that dies between a send and its record sends that one again.
 * - **Permissions are checked at delivery** (`ProjectRecipients`): a member
 *   who left, was disabled or lost the event's read permission receives
 *   nothing, and it is not an error.
 */
export class ProjectEventDelivery {
  public static readonly JOB = "project-events.deliver";

  protected readonly alepha = $inject(Alepha);
  protected readonly jobs = $inject(JobProvider);
  protected readonly catalog = $inject(ProjectEventCatalog);
  protected readonly recipients = $inject(ProjectRecipients);
  protected readonly listeners = $inject(ProjectEventListeners);
  protected readonly notifications = $inject(ProjectEventNotifications);
  protected readonly subscriptions = $repository(eventSubscriptions);
  protected readonly channels = $repository(notificationChannels);
  protected readonly endpoints = $inject(WebhookEndpointService);
  protected readonly outbox = $inject(WebhookOutbox);
  protected readonly projects = $repository(projects);
  protected readonly roomChannels = $inject(ChannelRoomRegistry);
  protected readonly users = $repository(users);
  protected readonly signatures = $inject(BotSignatures);
  protected readonly log = $logger();

  /**
   * Pushes the delivery job for one event when at least one unmuted
   * subscription exists or a listener hears it (#Q4227), inside the caller's
   * transaction so dispatch runs after commit (#Q3357).
   */
  public async enqueue(
    projectId: number,
    name: string,
    eventId: string,
    fields: Record<string, unknown> = {},
  ): Promise<string | undefined> {
    // A personal event (a mention, #Q4802) is delivered to its member's own
    // subscription only, and heard by no listener.
    const personal = this.catalog.find(name)?.personal;
    if (personal) {
      const memberId = fields[personal];
      if (typeof memberId !== "string") return undefined;
      const own = await this.subscriptions.findOne({
        where: { projectId, event: name, memberId, mutedAt: { isNull: true } },
      });
      if (!own) return undefined;
    } else {
      // One round trip: whether anyone is subscribed and whether an
      // automation listens are asked together (#Q4227).
      const [subscribed, listening] = await Promise.all([
        this.subscriptions.findOne({
          where: { projectId, event: name, mutedAt: { isNull: true } },
        }),
        this.listeners.listening(projectId, name),
      ]);
      if (!subscribed && !listening) return undefined;
    }
    return await this.jobs.push(
      ProjectEventDelivery.JOB,
      { eventId },
      { key: `project-event:${eventId}` },
    );
  }

  /**
   * Batched counterpart to {@link enqueue} (#Q5476): checks subscriptions and
   * listeners once per distinct `(projectId, name)` pair (and per distinct
   * `(projectId, name, memberId)` for personal events), then enqueues all
   * deliverable jobs in one `pushMany` bulk insert.
   *
   * Callers pass freshly-created event UUIDs from the same transaction, so
   * `key` is omitted on purpose: `JobProvider.pushMany` then takes its single
   * `executions.createMany` path instead of running per-item keyed lookups.
   */
  public async enqueueMany(
    events: Array<{
      projectId: number;
      name: string;
      eventId: string;
      fields?: Record<string, unknown>;
    }>,
  ): Promise<string[]> {
    if (events.length === 0) return [];

    const personalByPair = new Map<
      string,
      { projectId: number; name: string; memberIds: Set<string> }
    >();
    const generalPairs = new Map<string, { projectId: number; name: string }>();

    for (const event of events) {
      const personal = this.catalog.find(event.name)?.personal;
      if (personal) {
        const memberId = event.fields?.[personal];
        if (typeof memberId !== "string") continue;
        const pairKey = `${event.projectId}\u0000${event.name}`;
        let group = personalByPair.get(pairKey);
        if (!group) {
          group = {
            projectId: event.projectId,
            name: event.name,
            memberIds: new Set(),
          };
          personalByPair.set(pairKey, group);
        }
        group.memberIds.add(memberId);
      } else {
        const pairKey = `${event.projectId}\u0000${event.name}`;
        if (!generalPairs.has(pairKey)) {
          generalPairs.set(pairKey, {
            projectId: event.projectId,
            name: event.name,
          });
        }
      }
    }

    const activeGeneral = new Set<string>();
    const activePersonal = new Set<string>();

    await Promise.all([
      ...[...generalPairs.entries()].map(
        async ([pairKey, { projectId, name }]) => {
          const [subscribed, listening] = await Promise.all([
            this.subscriptions.findOne({
              where: { projectId, event: name, mutedAt: { isNull: true } },
            }),
            this.listeners.listening(projectId, name),
          ]);
          if (subscribed || listening) {
            activeGeneral.add(pairKey);
          }
        },
      ),
      ...[...personalByPair.values()].map(
        async ({ projectId, name, memberIds }) => {
          const rows = await this.subscriptions.findMany({
            where: {
              projectId,
              event: name,
              memberId: { inArray: [...memberIds] },
              mutedAt: { isNull: true },
            },
            columns: ["memberId"],
          });
          for (const row of rows) {
            if (row.memberId) {
              activePersonal.add(
                `${projectId}\u0000${name}\u0000${row.memberId}`,
              );
            }
          }
        },
      ),
    ]);

    const items: Array<{ payload: { eventId: string } }> = [];
    for (const event of events) {
      const personal = this.catalog.find(event.name)?.personal;
      if (personal) {
        const memberId = event.fields?.[personal];
        if (
          typeof memberId === "string" &&
          activePersonal.has(
            `${event.projectId}\u0000${event.name}\u0000${memberId}`,
          )
        ) {
          items.push({ payload: { eventId: event.eventId } });
        }
      } else if (activeGeneral.has(`${event.projectId}\u0000${event.name}`)) {
        items.push({ payload: { eventId: event.eventId } });
      }
    }

    if (items.length === 0) return [];
    return await this.jobs.pushMany(ProjectEventDelivery.JOB, items);
  }

  /**
   * The delivery job's body: every unmuted subscription to the event whose
   * filter matches, each channel in its own memoised step, then each
   * listener (#Q4227) in a step of its own.
   */
  public async deliver(
    event: ProjectEvent,
    step: (name: string, fn: () => Promise<boolean>) => Promise<boolean>,
  ): Promise<number> {
    const sent = await this.tell(event, step);
    // A personal event reaches its member and nothing else (#Q4802).
    if (this.catalog.find(event.name)?.personal) return sent;
    for (const listener of this.listeners.all()) {
      if (!(await listener.listens(event.projectId, event.name))) continue;
      await step(`listen.${listener.name}`, async () => {
        await listener.receive(event);
        return true;
      });
    }
    return sent;
  }

  /**
   * The subscriptions' half of {@link deliver}.
   */
  protected async tell(
    event: ProjectEvent,
    step: (name: string, fn: () => Promise<boolean>) => Promise<boolean>,
  ): Promise<number> {
    const definition = this.catalog.find(event.name);
    if (!definition) return 0;
    // A personal event (#Q4802) reads its member's own row only: every
    // member has one, so a project-wide read would cap them at 500.
    const personalId = definition.personal
      ? event.fields[definition.personal]
      : undefined;
    if (definition.personal && typeof personalId !== "string") return 0;
    const rows = await this.subscriptions.findMany({
      where: {
        projectId: event.projectId,
        event: event.name,
        mutedAt: { isNull: true },
        ...(typeof personalId === "string" ? { memberId: personalId } : {}),
      },
      orderBy: "createdAt",
      limit: 500,
    });
    const project = await this.projects.findById(event.projectId);
    if (!project) return 0;
    let sent = 0;
    // Whether the event's actor is a member, read once for the rows whose
    // `notMembers` asks (#Q4055).
    let actorIsMember: boolean | undefined;
    const isMemberActor = async () => {
      if (!event.actorId) return false;
      actorIsMember ??= await this.recipients.isMember(
        event.projectId,
        event.actorId,
      );
      return actorIsMember;
    };
    for (const row of rows) {
      if (definition.personal && row.memberId !== personalId) continue;
      if (!this.matches(row.filter, definition.filter?.field, event)) continue;
      // Outside reporters only, on request: a member's own report is skipped
      // for every row that asks (#Q4055), a channel's included.
      if (row.notMembers && (await isMemberActor())) continue;
      // A channel: posted as the project, with no member to check (#Q3891).
      if (row.channelId) {
        const channelId = row.channelId;
        if (
          await step(`deliver.${row.id}.channel`, () =>
            this.post(channelId, project, event),
          )
        )
          sent++;
        continue;
      }
      if (!row.memberId) continue;
      // What the member did themselves, skipped on request (#Q3916).
      if (row.notMine && event.actorId === row.memberId) continue;
      const refusal = await this.recipients.refusal(
        event.projectId,
        row.memberId,
        definition.permission,
      );
      if (refusal) continue;
      const account = await this.users.findById(row.memberId);
      if (!account) continue;
      for (const channel of row.channels) {
        // The inbox and the phones belong to the account, whatever the
        // address's spelling.
        const contact =
          channel === "email" ? account.email : `lore-user:${account.id}`;
        if (!contact) continue;
        if (
          await step(`deliver.${row.id}.${channel}`, () =>
            this.send(channel, contact, project, event, row.channels),
          )
        )
          sent++;
      }
    }
    return sent;
  }

  /**
   * Whether a subscription's filter admits an event: no filter admits
   * every one, a filter compares the catalog's filter field.
   */
  public matches(
    filter: string | undefined,
    field: string | undefined,
    event: Pick<ProjectEvent, "fields">,
  ): boolean {
    if (!filter) return true;
    if (!field) return false;
    const value = event.fields[field];
    return value !== null && value !== undefined && String(value) === filter;
  }

  /**
   * The event's message, as the member reads it.
   */
  public render(
    event: Pick<ProjectEvent, "name" | "fields">,
    lang: string,
  ): { title: string; text: string } {
    return this.catalog.get(event.name).message(event.fields, lang);
  }

  /**
   * Posts the event to a project's notification channel: a Discord channel
   * through its template, a webhook through the framework's outbox.
   */
  public async post(
    channelId: string,
    project: { id: number; slug?: string | null; title: string },
    event: ProjectEvent,
  ): Promise<boolean> {
    const channel = await this.channels.findOne({
      where: { projectId: project.id, id: channelId },
    });
    if (!channel) return false;
    if (channel.kind === "webhook")
      return this.call(channel.endpointId, project, event);
    // A chat room (#Q4052): the event's message, posted as Lore. An
    // archived room takes nothing.
    if (channel.kind === "chat") {
      if (!channel.roomId) return false;
      const variables = await this.variables(project, event);
      const body = [
        `**${variables.title}**`,
        variables.text,
        variables.href ? variables.url : "",
      ]
        .filter(Boolean)
        .join("\n");
      return this.roomChannels.post(project.id, channel.roomId, body);
    }
    await this.notifications.discord.push({
      lang: this.notifications.lang,
      variables: { ...(await this.variables(project, event)), channelId },
    });
    return true;
  }

  /**
   * Hands the event to a webhook endpoint (#Q3900). Lore picks the receiver
   * from its own subscription, so the framework's fan-out is not used: one
   * delivery to this endpoint, whose envelope id is the event's, so a
   * receiver dedupes a retry of this job. The URL is checked again here: a
   * literal private address set behind Lore's back is refused at the call.
   */
  protected async call(
    endpointId: string | undefined,
    project: { id: number; title: string },
    event: ProjectEvent,
  ): Promise<boolean> {
    if (!endpointId) return false;
    const endpoint = await this.endpoints
      .get(endpointId, { scope: ProjectChannelService.scope(project.id) })
      .catch(() => undefined);
    if (!endpoint || endpoint.status === "disabled") return false;
    try {
      this.alepha.inject(ProjectChannelService).webhookUrl(endpoint.url);
    } catch {
      this.log.warn("Webhook channel refused: a private address", {
        endpointId,
      });
      return false;
    }
    const href = typeof event.fields.url === "string" ? event.fields.url : "";
    const bot = await this.signatures.resolveOne(
      event.projectId,
      undefined,
      event.bot,
    );
    await this.outbox.enqueueIds(
      {
        id: event.id,
        type: event.name,
        timestamp: new Date(event.occurredAt).toISOString(),
        data: {
          project: { id: project.id, title: project.title },
          subject: { kind: event.subjectKind, id: event.subjectId ?? null },
          fields: event.fields,
          // A webhook has no text to say it in.
          ...(bot
            ? {
                bot: {
                  name: bot.name,
                  ...(bot.handle ? { handle: bot.handle } : {}),
                },
              }
            : {}),
          url: `${String(this.alepha.env.PUBLIC_URL ?? "")}${href}`,
        },
      },
      [endpointId],
    );
    return true;
  }

  /**
   * "By Triager." after the text of an event a bot caused (#Q5918): the one
   * place that says it, so no message of the catalog does. A personal event
   * names who wrote it in its title already.
   */
  protected async signed(event: ProjectEvent, text: string): Promise<string> {
    if (!event.bot || this.catalog.find(event.name)?.personal) return text;
    const bot = await this.signatures.resolveOne(
      event.projectId,
      undefined,
      event.bot,
    );
    if (!bot) return text;
    const body = text.trimEnd();
    const gap = !body ? "" : /[.!?:…]$/.test(body) ? " " : ". ";
    return `${body}${gap}By ${bot.name}.`;
  }

  /**
   * What the event's templates render.
   */
  public async variables(
    project: { id: number; slug?: string | null; title: string },
    event: ProjectEvent,
  ) {
    const message = this.render(event, this.notifications.lang);
    const badge = this.catalog.find(event.name)?.badge;
    const href = typeof event.fields.url === "string" ? event.fields.url : "";
    const baseUrl = String(this.alepha.env.PUBLIC_URL ?? "")
      .trim()
      .replace(/\/+$/, "");
    const slug = project.slug || `project-${project.id}`;
    return {
      projectTitle: project.title,
      title: message.title,
      text: await this.signed(event, message.text),
      href,
      url: `${baseUrl}${href}`,
      scope: `project:${project.id}`,
      ...(event.source ? { source: event.source } : {}),
      ...(badge ? { badge } : {}),
      ...(baseUrl
        ? { manageUrl: `${baseUrl}/${slug}/settings/notifications?mine=1` }
        : {}),
    };
  }

  protected async send(
    channel: SubscriptionChannel,
    contact: string,
    project: { id: number; slug?: string | null; title: string },
    event: ProjectEvent,
    channels: SubscriptionChannel[],
  ): Promise<boolean> {
    const lang = this.notifications.lang;
    const variables = await this.variables(project, event);
    switch (channel) {
      case "email":
        await this.notifications.email.push({ contact, lang, variables });
        break;
      case "push":
        await this.notifications.push.push({
          contact,
          lang,
          variables: channels.includes("inapp")
            ? { ...variables, inboxAt: event.occurredAt }
            : variables,
        });
        break;
      default:
        await this.notifications.inbox.push({ contact, lang, variables });
    }
    return true;
  }
}
