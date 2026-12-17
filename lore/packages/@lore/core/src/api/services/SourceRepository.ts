import { $inject, type Infer, type ZObject, z } from "alepha";
import {
  DatabaseProvider,
  DbConflictError,
  DbEntityNotFoundError,
  type EntityPrimitive,
  Repository,
} from "alepha/orm";
import { ConflictError } from "alepha/server";

import { ProjectEvents } from "./ProjectEvents.ts";

/**
 * How a source writes a change that must be recorded as a fact: the change and
 * its event, in one database transaction, or neither (#Q3899, #Q5332).
 *
 * Uses normal repository `create` / `updateOne` inside `database.transactional`,
 * committing the entity change, the `project_events` row (#Q3889) and, when
 * someone is subscribed, its delivery job (#Q3890, dispatched after commit).
 */
export class SourceRepository<T extends ZObject> extends Repository<T> {
  protected static readonly sources = new WeakMap<
    EntityPrimitive<any>,
    unknown
  >();
  protected readonly database = $inject(DatabaseProvider);
  protected readonly projectEvents = $inject(ProjectEvents);

  public static of<S extends ZObject>(
    entity: EntityPrimitive<S>,
  ): new () => SourceRepository<S> {
    const cached = this.sources.get(entity) as
      | (new () => SourceRepository<S>)
      | undefined;
    if (cached) return cached;
    class EntitySourceRepository extends SourceRepository<S> {
      constructor() {
        super(entity);
      }
    }
    this.sources.set(entity, EntitySourceRepository);
    return EntitySourceRepository;
  }

  public async sourceCreate(
    data: Parameters<Repository<T>["create"]>[0],
    where: Parameters<Repository<T>["updateOne"]>[0],
    event: SourceEvent,
  ): Promise<Infer<T>> {
    try {
      return await this.database.transactional(async () => {
        if (await this.findOne({ where })) {
          throw new ConflictError("Source transition was already recorded");
        }
        const entity = await this.create(data);
        const fields = event.generatedIdField
          ? {
              ...event.fields,
              [event.generatedIdField]: (entity as Record<string, unknown>)[
                this.id.key as string
              ],
            }
          : event.fields;
        await this.projectEvents.emit({
          projectId: event.projectId,
          name: event.name,
          subjectId: event.subjectId,
          fields,
          ...(event.actorId ? { actorId: event.actorId } : {}),
        });
        return entity;
      });
    } catch (error) {
      if (error instanceof DbConflictError) {
        throw new ConflictError("Source transition was already recorded");
      }
      throw error;
    }
  }

  public async sourceUpdate(
    where: Parameters<Repository<T>["updateOne"]>[0],
    data: Parameters<Repository<T>["updateOne"]>[1],
    event: SourceEvent,
    opts: {
      /**
       * The `updatedAt` stamp to write instead of now: a writer guarding on
       * the row's `updatedAt` stamps it strictly later (#Q5090).
       */
      now?: string;
    } = {},
  ): Promise<Infer<T>> {
    return await this.database.transactional(async () => {
      let entity: Infer<T>;
      try {
        entity = await this.updateOne(
          where,
          data,
          opts.now ? { now: opts.now } : {},
        );
      } catch (error) {
        if (error instanceof DbEntityNotFoundError) {
          throw new ConflictError("Source transition was already recorded");
        }
        throw error;
      }
      await this.projectEvents.emit({
        projectId: event.projectId,
        name: event.name,
        subjectId: event.subjectId,
        fields: event.fields,
        ...(event.actorId ? { actorId: event.actorId } : {}),
      });
      return entity;
    });
  }

  public async sourceSave(entity: Infer<T>, event: SourceEvent): Promise<void> {
    const row = { ...(entity as Record<string, unknown>) };
    for (const key of Object.keys(z.schema.shape(this.entity.schema)))
      if (row[key] === undefined) row[key] = null;
    const id = row[this.id.key as string] as string | number;
    const version = this.versionField();
    const where: Record<string, unknown> = { [this.id.key]: id };
    if (version && typeof row[version.key] === "number")
      where[version.key] = row[version.key];
    const updated = await this.sourceUpdate(where as never, row as never, {
      ...event,
      resourceId: id,
    });
    for (const key of Object.keys(z.schema.shape(this.entity.schema)))
      (entity as Record<string, unknown>)[key] = undefined;
    Object.assign(entity, updated);
  }
}

export interface SourceEvent {
  projectId: number;
  /**
   * The project event's name (`ProjectEventCatalog`).
   */
  name: string;
  /**
   * The event's subject id (`ProjectEventInput.subjectId`).
   */
  subjectId?: string | number;
  fields: Record<string, unknown>;
  /**
   * The account whose action caused the event (`ProjectEventInput.actorId`).
   */
  actorId?: string;
  resourceId?: string | number;
  generatedIdField?: string;
}
