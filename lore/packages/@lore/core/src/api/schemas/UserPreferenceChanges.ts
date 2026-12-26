import type { UserPreferenceChange } from "./userPreferenceChangeSchema.ts";

type Entry = Record<string, unknown>;
type EntriesChange = NonNullable<UserPreferenceChange["entries"]>[string];

/**
 * What a {@link UserPreferenceChange} does, once for the server, which applies
 * it to the row, and the browser, which applies one it has not saved yet.
 */
export class UserPreferenceChanges {
  /**
   * The value after the change. A list left with no entry goes with its field.
   */
  public static apply(
    value: Record<string, unknown>,
    change: UserPreferenceChange,
  ): Record<string, unknown> {
    const next = new Map(Object.entries(value));
    for (const field of change.unset ?? []) next.delete(field);
    for (const [field, it] of Object.entries(change.set ?? {})) {
      next.set(field, it);
    }
    for (const [field, entries] of Object.entries(change.entries ?? {})) {
      const current = next.get(field);
      const list = UserPreferenceChanges.applyEntries(
        Array.isArray(current) ? current : [],
        entries,
      );
      if (list.length > 0) next.set(field, list);
      else next.delete(field);
    }
    return Object.fromEntries(next);
  }

  /**
   * One change that does what `older` then `newer` do.
   */
  public static merge(
    older: UserPreferenceChange | undefined,
    newer: UserPreferenceChange | undefined,
  ): UserPreferenceChange | undefined {
    if (!older || !newer) return newer ?? older;
    const set = new Map(Object.entries(older.set ?? {}));
    const unset = new Set(older.unset);
    const entries = new Map(Object.entries(older.entries ?? {}));
    for (const field of newer.unset ?? []) {
      set.delete(field);
      entries.delete(field);
      unset.add(field);
    }
    for (const [field, it] of Object.entries(newer.set ?? {})) {
      unset.delete(field);
      entries.delete(field);
      set.set(field, it);
    }
    for (const [field, later] of Object.entries(newer.entries ?? {})) {
      const earlier = entries.get(field) ?? {};
      entries.set(field, {
        set: UserPreferenceChanges.applyEntries(earlier.set ?? [], later),
        // Removed then added again keeps both: it goes last, as it did.
        remove: [
          ...new Set([...(earlier.remove ?? []), ...(later.remove ?? [])]),
        ],
      });
    }
    return {
      ...(set.size > 0 && { set: Object.fromEntries(set) }),
      ...(unset.size > 0 && { unset: [...unset] }),
      ...(entries.size > 0 && { entries: Object.fromEntries(entries) }),
    };
  }

  /**
   * What turned one list of named entries into the other, `undefined` when
   * nothing did.
   *
   * An entry is the same when it is the same object, not when it reads the
   * same: one saved again as it was is sent, since another tab may have
   * changed or removed it, and the entries it was saved beside are not.
   */
  public static betweenEntries(
    before: Entry[],
    after: Entry[],
  ): EntriesChange | undefined {
    const known = new Set(before);
    const names = new Set(after.map((entry) => entry.name));
    const set = after.filter((entry) => !known.has(entry));
    const remove = before
      .map((entry) => entry.name)
      .filter((name): name is string => typeof name === "string")
      .filter((name) => !names.has(name));
    if (set.length === 0 && remove.length === 0) return undefined;
    return {
      ...(set.length > 0 && { set }),
      ...(remove.length > 0 && { remove }),
    };
  }

  protected static applyEntries(list: Entry[], change: EntriesChange): Entry[] {
    const removed = new Set<unknown>(change.remove);
    const next = list.filter((entry) => !removed.has(entry?.name));
    for (const entry of change.set ?? []) {
      const at = next.findIndex((it) => it?.name === entry.name);
      if (at === -1) next.push(entry);
      else next[at] = entry;
    }
    return next;
  }
}
