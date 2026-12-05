import type { PrimitiveSide } from "alepha";
import {
  $inject,
  createPrimitive,
  type Infer,
  Primitive,
  type ZObject,
} from "alepha";
import { KIND } from "alepha/internal";
import type { UserAccount } from "alepha/security";

import { ParameterProvider } from "../services/ParameterProvider.ts";

/**
 * The options of a `$parameter`: its name, schema, default value and
 * optional migration.
 */
export interface ParameterPrimitiveOptions<T extends ZObject> {
  /**
   * Parameter name using dot notation for tree hierarchy.
   * Examples: "app.features", "app.pricing.tiers", "system.limits"
   */
  name?: string;

  /**
   * Human-readable description of the parameter.
   */
  description?: string;

  /**
   * Zod schema defining the parameter structure.
   */
  schema: T;

  /**
   * Default value used when no parameter exists in database.
   */
  default: Infer<T>;

  /**
   * Optional migration function for schema changes.
   * Receives the raw DB value and returns a transformed value matching the new schema.
   * Runs before validation, if the result is valid, it's used directly.
   * If not provided or returns an invalid value, falls through to merge/default cascade.
   */
  migrate?: (old: unknown) => Infer<T>;

  /**
   * Optional rules a value must follow beyond its schema, such as a setting
   * that needs another one. Called by every save of a new value, after the
   * schema check; it throws to refuse, and the save answers 400 with the
   * error's message. Not called for the seed from `default` nor for an
   * automatic migration, which write what is already in force.
   */
  validate?: (value: Infer<T>) => void;
}

export class ParameterPrimitive<T extends ZObject> extends Primitive<
  ParameterPrimitiveOptions<T>
> {
  /**
   * `boot` for the pure controller rule: registers itself with the parameter provider at init.
   */
  public static override readonly side: PrimitiveSide = "boot";

  protected readonly provider = $inject(ParameterProvider);

  /**
   * Parameter name (uses property key if not specified).
   */
  public get name(): string {
    return (
      this.options.name ||
      `${this.config.service.name}.${this.config.propertyKey}`
    );
  }

  /**
   * The Zod schema for this parameter.
   */
  public get schema(): T {
    return this.options.schema;
  }

  /**
   * Get the cached current content, falling back to default.
   * Synchronous access for admin API.
   */
  public get cachedCurrentContent(): Infer<T> {
    return this.provider.getCachedCurrentContent(this.name) as Infer<T>;
  }

  /**
   * Whether the parameter is using its default value (no DB value loaded).
   */
  public get isUsingDefault(): boolean {
    return this.provider.isUsingDefault(this.name);
  }

  /**
   * Get the current parameter value asynchronously.
   * Lazy-loads from database on first call.
   * Checks if a cached next version has become current.
   */
  public get(): Promise<Infer<T>> {
    return this.provider.get(this.name) as Promise<Infer<T>>;
  }

  /**
   * Load current and next values from database.
   */
  public async load(): Promise<void> {
    await this.provider.load(this.name);
  }

  /**
   * Set a new parameter value.
   *
   * @param value - The new parameter value
   * @param options - Optional settings (activation date, creator info, etc.)
   */
  public async set(
    value: Infer<T>,
    options: SetParameterOptions = {},
  ): Promise<void> {
    await this.provider.set(this.name, value, {
      activationDate: options.activationDate,
      changeDescription: options.changeDescription,
      tags: options.tags,
      creatorId: options.user?.id,
      creatorName: options.user?.name ?? options.user?.email,
    });
  }

  /**
   * Subscribe to parameter changes.
   * Returns an unsubscribe function.
   */
  public sub(fn: (curr: Infer<T>) => void): () => void {
    return this.provider.sub(this.name, fn as (v: unknown) => void);
  }

  /**
   * Reload parameter from database, for a manual refresh. Same as
   * {@link load}.
   */
  public async reload(): Promise<void> {
    await this.provider.load(this.name);
  }

  /**
   * Get version history for this parameter.
   */
  public async getHistory(options?: { limit?: number; offset?: number }) {
    return this.provider.getHistory(this.name, options);
  }

  /**
   * Get a specific version of this parameter.
   */
  public async getVersion(version: number) {
    return this.provider.getVersion(this.name, version);
  }

  /**
   * Get the version of this parameter that was in force at `at`, use it when
   * a decision belongs to the time of an EVENT rather than the time of the
   * read (an offline capture uploaded later must be evaluated with the values
   * that were live when it happened). `null` when `at` predates version 1.
   *
   * @see ParameterProvider.getVersionAt
   */
  public async getVersionAt(at: string | Date) {
    return this.provider.getVersionAt(this.name, at);
  }

  /**
   * Delete all versions of this parameter.
   */
  public async delete(): Promise<void> {
    await this.provider.delete(this.name);
  }

  /**
   * Rollback to a specific version.
   */
  public async rollback(
    version: number,
    options?: SetParameterOptions,
  ): Promise<void> {
    await this.provider.rollback(this.name, version, {
      activationDate: options?.activationDate,
      tags: options?.tags,
      changeDescription: options?.changeDescription,
      creatorId: options?.user?.id,
      creatorName: options?.user?.name ?? options?.user?.email,
    });
    await this.provider.load(this.name);
  }

  /**
   * Called after primitive creation to register with provider.
   */
  protected onInit(): void {
    this.provider.register(this);
  }
}

/**
 * Declares a named, schema-validated runtime parameter - configuration that
 * lives in the database, is editable from the admin UI, and is versioned with
 * `rollback()`. Read it with `get()`; every change records who made it.
 *
 * @example
 * ```typescript
 * class FeatureFlags {
 *   checkout = $parameter({
 *     name: "checkout.flags",
 *     schema: z.object({ oneClick: z.boolean() }),
 *     default: { oneClick: false },
 *   });
 *
 *   async isOneClickEnabled() {
 *     return (await this.checkout.get()).oneClick;
 *   }
 * }
 * ```
 */
export const $parameter = <T extends ZObject>(
  options: ParameterPrimitiveOptions<T>,
) => {
  return createPrimitive(ParameterPrimitive<T>, options);
};

$parameter[KIND] = ParameterPrimitive;

export interface SetParameterOptions {
  /**
   * User making the change (for audit trail).
   */
  user?: Pick<UserAccount, "id" | "email" | "name">;

  /**
   * When this parameter should become active.
   * Default is immediate (now).
   */
  activationDate?: Date;

  /**
   * Description of the change.
   */
  changeDescription?: string;

  /**
   * Tags for filtering/categorization.
   */
  tags?: string[];
}
