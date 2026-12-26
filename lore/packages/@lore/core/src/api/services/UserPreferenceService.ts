import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, DbConflictError } from "alepha/orm";
import { BadRequestError, ConflictError } from "alepha/server";

import { userPreferences } from "../entities/userPreferences.ts";
import { UserPreferenceChanges } from "../schemas/UserPreferenceChanges.ts";
import type { UserPreferenceChange } from "../schemas/userPreferenceChangeSchema.ts";
import { USER_PREFERENCE_MAX_BYTES } from "../schemas/userPreferenceSchema.ts";

/**
 * Each user's preferences (#Q4417): one `user_preferences` row per user and
 * key. A write names what changed (#Q6381), so two tabs or devices with the
 * same table open keep each other's changes, and the last one wins only on
 * what both changed.
 */
export class UserPreferenceService {
  /**
   * How many times a change is applied again because another write came
   * between its read and its write.
   */
  protected readonly attempts = 5;

  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly preferences = $repository(userPreferences);

  /**
   * The value stored under `key`, or `null` when the user never wrote it.
   */
  public async get(
    userId: string,
    key: string,
  ): Promise<Record<string, unknown> | null> {
    const row = await this.preferences.findOne({
      where: { userId: { eq: userId }, key: { eq: key } },
    });
    return row ? (row.value as Record<string, unknown>) : null;
  }

  /**
   * Apply a change to the value stored under `key`, and answer the value it
   * leaves. Refused (400) past {@link USER_PREFERENCE_MAX_BYTES} of JSON.
   */
  public async change(
    userId: string,
    key: string,
    change: UserPreferenceChange,
  ): Promise<Record<string, unknown>> {
    for (let attempt = 0; attempt < this.attempts; attempt++) {
      const row = await this.preferences.findOne({
        where: { userId: { eq: userId }, key: { eq: key } },
      });
      const value = UserPreferenceChanges.apply(row?.value ?? {}, change);
      this.assertFits(value);
      if (row) {
        // Only over the value that was read: a write made since would be lost.
        const written = await this.preferences.updateMany(
          { id: { eq: row.id }, updatedAt: { eq: row.updatedAt } },
          { value },
          { now: this.after(row.updatedAt) },
        );
        if (written.length > 0) return value;
        continue;
      }
      try {
        await this.preferences.create({ userId, key, value });
        return value;
      } catch (error) {
        // The first write of the key, made by two tabs at once.
        if (!(error instanceof DbConflictError)) throw error;
      }
    }
    throw new ConflictError("This preference is being changed elsewhere.");
  }

  /**
   * Now, or just past `previous` when both fall in one millisecond: the
   * stamp is what tells a value read from the one written over it.
   */
  protected after(previous: string): string {
    return this.dateTime
      .of(Math.max(this.dateTime.nowMillis(), Date.parse(previous) + 1))
      .toISOString();
  }

  protected assertFits(value: Record<string, unknown>): void {
    const size = new TextEncoder().encode(JSON.stringify(value)).length;
    if (size > USER_PREFERENCE_MAX_BYTES) {
      throw new BadRequestError(
        `A preference holds at most ${USER_PREFERENCE_MAX_BYTES} bytes of JSON, this one ${size}.`,
      );
    }
  }
}
