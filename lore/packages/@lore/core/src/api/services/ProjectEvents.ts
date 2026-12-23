import { $inject, Alepha } from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, DatabaseProvider } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";

import { type ProjectEvent, projectEvents } from "../entities/projectEvents.ts";
import type { BotSignature } from "../schemas/botSignatureSchema.ts";
import type { ProjectEventFields } from "../schemas/projectEventFieldsSchema.ts";
import { BotSignatures } from "./BotSignatures.ts";
import { JobKeyService } from "./JobKeyService.ts";
import {
  ProjectEventCatalog,
  type ProjectEventFieldKind,
} from "./ProjectEventCatalog.ts";
import { ProjectEventDelivery } from "./ProjectEventDelivery.ts";

/**
 * Records project events (#Q3889, #Q5332). `emit` writes the `project_events`
 * row and, when someone is subscribed or listening, pushes its
 * `project-events.deliver` job inside the caller's open transaction (or opens
 * one), so the event and its delivery job commit or roll back with the change
 * that caused it and dispatch runs after commit (#Q3357).
 */
export class ProjectEvents {
  /**
   * Fields every event carries: the project's title, the subject's title,
   * and the subject's path in Lore.
   */
  public static readonly COMMON: Record<string, ProjectEventFieldKind> = {
    project: "text",
    title: "text",
    url: "text",
  };
  /**
   * The most rows one nightly prune deletes. Sized from a week of real quest
   * activity in production (written on #Q3889): project Alepha went from
   * quest 3500 to 3909 in 6.2 days, about 460 creates a week, so with as many
   * accepts and a few holds about 1,000 quest events a week, and well under
   * 200 events a day across the instance. The bound keeps a margin of ten.
   */
  public static readonly PRUNE_LIMIT = 2_000;
  /**
   * How long an event is kept. It feeds delivery; it is not a page.
   */
  public static readonly RETENTION_DAYS = 30;

  protected readonly alepha = $inject(Alepha);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly database = $inject(DatabaseProvider);
  protected readonly catalog = $inject(ProjectEventCatalog);
  protected readonly events = $repository(projectEvents);
  protected readonly delivery = $inject(ProjectEventDelivery);
  protected readonly signatures = $inject(BotSignatures);

  /**
   * Records one project event and, when someone is subscribed or listening,
   * enqueues its delivery job. Joins the caller's open transaction or starts
   * one of its own.
   */
  public async emit(input: ProjectEventInput): Promise<ProjectEvent> {
    const definition = this.catalog.get(input.name);
    const kinds = { ...ProjectEvents.COMMON, ...definition.fields };
    const fields = this.fields(kinds, input.fields);
    const now = this.dateTime.nowISOString();
    const id = this.crypto.randomUUID();
    const jobId =
      input.jobId === null
        ? undefined
        : (input.jobId ?? (await this.callerJob()));
    const bot = await this.callerBot(jobId);
    return await this.database.transactional(async () => {
      const event = await this.events.create({
        id,
        projectId: input.projectId,
        name: input.name,
        subjectKind: definition.subject,
        ...(input.subjectId === undefined
          ? {}
          : { subjectId: String(input.subjectId) }),
        fields,
        ...(input.actorId ? { actorId: input.actorId } : {}),
        ...(jobId ? { jobId } : {}),
        ...(bot ? { bot } : {}),
        ...(input.source ? { source: input.source } : {}),
        occurredAt: now,
      });
      await this.delivery.enqueue(
        input.projectId,
        input.name,
        event.id,
        fields,
      );
      return event;
    });
  }

  /**
   * Records several project events in one transaction (#Q5476): bulk-inserts
   * every `project_events` row with one `createMany` and hands them to
   * `ProjectEventDelivery.enqueueMany` so subscription/listener checks and
   * delivery job inserts stay flat regardless of batch size.
   */
  public async emitMany(inputs: ProjectEventInput[]): Promise<ProjectEvent[]> {
    if (inputs.length === 0) return [];
    const now = this.dateTime.nowISOString();
    const needsCallerJob = inputs.some((input) => input.jobId === undefined);
    const defaultJobId = needsCallerJob ? await this.callerJob() : undefined;
    const callerBot = await this.callerBot(defaultJobId);

    const rows = inputs.map((input) => {
      const definition = this.catalog.get(input.name);
      const kinds = { ...ProjectEvents.COMMON, ...definition.fields };
      const fields = this.fields(kinds, input.fields);
      const jobId =
        input.jobId === null ? undefined : (input.jobId ?? defaultJobId);
      return {
        id: this.crypto.randomUUID(),
        projectId: input.projectId,
        name: input.name,
        subjectKind: definition.subject,
        ...(input.subjectId === undefined
          ? {}
          : { subjectId: String(input.subjectId) }),
        fields,
        ...(input.actorId ? { actorId: input.actorId } : {}),
        ...(jobId ? { jobId } : {}),
        ...(callerBot && jobId === callerBot.jobId ? { bot: callerBot } : {}),
        ...(input.source ? { source: input.source } : {}),
        occurredAt: now,
      };
    });

    return await this.database.transactional(async () => {
      const created = await this.events.createMany(rows);
      await this.delivery.enqueueMany(
        created.map((event) => ({
          projectId: event.projectId,
          name: event.name,
          eventId: event.id,
          fields: event.fields,
        })),
      );
      return created;
    });
  }

  /**
   * The host job whose key made the current request (#Q4227), if a job key
   * made it. Resolved here rather than injected: the key service reaches
   * the MCP scope, which most event sources never load.
   */
  protected async callerJob(): Promise<string | undefined> {
    const request = this.alepha.store.get("alepha.http.request") as
      | { user?: UserAccountToken }
      | undefined;
    if (!request?.user) return undefined;
    const key = await this.alepha
      .inject(JobKeyService)
      .scopeOf(request.user)
      .catch(() => undefined);
    return key?.jobId;
  }

  /**
   * The signature of an event `jobId` caused (#Q5918): the current request's
   * bot, when that job is the one behind it. An event about another job, or
   * with none, is Lore's own.
   */
  protected async callerBot(
    jobId: string | undefined,
  ): Promise<BotSignature | undefined> {
    if (!jobId) return undefined;
    const bot = await this.signatures.current();
    return bot?.jobId === jobId ? bot : undefined;
  }

  /**
   * Deletes events older than the retention, oldest first, at most
   * {@link PRUNE_LIMIT} rows per call. Run by the nightly tick.
   */
  public async prune(): Promise<number> {
    const cutoff = this.dateTime
      .now()
      .subtract(ProjectEvents.RETENTION_DAYS, "days")
      .toISOString();
    let pruned = 0;
    while (pruned < ProjectEvents.PRUNE_LIMIT) {
      const rows = await this.events.findMany({
        where: { occurredAt: { lt: cutoff } },
        orderBy: "occurredAt",
        columns: ["id"],
        limit: 100,
      });
      if (!rows.length) break;
      pruned += (
        await this.events.deleteMany({
          id: { inArray: rows.map((row) => row.id) },
        })
      ).length;
      if (rows.length < 100) break;
    }
    return pruned;
  }

  /**
   * Only declared fields, each of the kind declared. A value of the wrong
   * kind becomes null rather than failing the change it is recorded with.
   */
  protected fields(
    kinds: Record<string, ProjectEventFieldKind>,
    input: Record<string, unknown>,
  ): ProjectEventFields {
    const fields: ProjectEventFields = {};
    for (const [key, kind] of Object.entries(kinds)) {
      if (!Object.hasOwn(input, key)) continue;
      const value = input[key];
      if (value === null || value === undefined) fields[key] = null;
      else if (kind === "number")
        fields[key] =
          typeof value === "number" && Number.isFinite(value) ? value : null;
      else if (kind === "boolean")
        fields[key] = typeof value === "boolean" ? value : null;
      else
        fields[key] =
          typeof value === "string" ? this.truncate(value, 16_384) : null;
    }
    return fields;
  }

  protected truncate(value: string, bytes: number): string {
    const encoder = new TextEncoder();
    if (encoder.encode(value).byteLength <= bytes) return value;
    let end = Math.min(value.length, bytes);
    while (end > 0 && encoder.encode(value.slice(0, end)).byteLength > bytes)
      end--;
    return value.slice(0, end);
  }
}

export interface ProjectEventInput {
  projectId: number;
  name: string;
  /**
   * The subject's id: a per-project number for quests, epics, releases and
   * feedback, the row id for the rest.
   */
  subjectId?: string | number;
  fields: Record<string, unknown>;
  /**
   * The account whose action caused it, when one did (#Q3916).
   */
  actorId?: string;
  /**
   * The host job that caused it (#Q4227). Absent, the job whose key made
   * the current request, if one did. `null`, no job: for an event the
   * current request did not cause, such as one recorded by work deferred
   * to its end (#Q4331).
   */
  jobId?: string | null;
  /**
   * What the event quotes, see `projectEvents.source`.
   */
  source?: string;
}
