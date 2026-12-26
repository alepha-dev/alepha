import {
  DATA_TABLE_PERSISTED_SUFFIXES,
  type DataTablePersistenceStorage,
  localStorageDataTableStorage,
} from "@alepha/ui/table";
import { useClient, useQuery } from "alepha/react";
import { useEffect, useRef } from "react";

import type { UserPreferenceController } from "../../../../api/controllers/UserPreferenceController.ts";
import { UserPreferenceChanges } from "../../../../api/schemas/UserPreferenceChanges.ts";
import type { UserPreferenceChange } from "../../../../api/schemas/userPreferenceChangeSchema.ts";
import type { UserPreferenceResource } from "../../../../api/schemas/userPreferenceSchema.ts";
import {
  type UnsavedCopy,
  UserPreferenceOutbox,
} from "./UserPreferenceOutbox.ts";

/**
 * The facets that are a list of named entries: a write of one says which
 * names it adds, replaces or removes, so two tabs that each save a set of
 * filters keep both (#Q6381).
 */
const NAMED_LISTS: ReadonlySet<string> = new Set(["savedFilters"]);

/**
 * Where an earlier Lore kept the state it had not saved yet, whole. Read once
 * by a browser that still holds one.
 */
const UNSAVED_VALUE_SUFFIX = "unsaved";

/**
 * A DataTable storage over one user preference (#Q4417): the table's facets
 * (`filters`, `sort`, `columns`...) are the fields of one JSON object stored
 * on the server under `key`.
 *
 * Synchronous, as `DataTablePersistenceStorage` must be: it answers from
 * `values`, loaded before the table mounts, and every write changes them at
 * once and hands what changed to `save`, never the whole object: another tab
 * may have saved the rest since (#Q6381). A write that changes nothing saves
 * nothing. A key other than its own goes to `localStorage`, as it would
 * without this storage.
 */
export const createUserPreferenceStorage = (
  key: string,
  initial: Record<string, unknown>,
  save: (change: UserPreferenceChange) => void,
): DataTablePersistenceStorage => {
  let values = { ...initial };
  return {
    read: (readKey, suffix) =>
      readKey === key
        ? values[suffix]
        : localStorageDataTableStorage.read(readKey, suffix),
    write: (writeKey, suffix, value) => {
      if (writeKey !== key) {
        localStorageDataTableStorage.write(writeKey, suffix, value);
        return;
      }
      const change = facetChange(suffix, values[suffix], value);
      const next = { ...values };
      if (value === undefined) delete next[suffix];
      else next[suffix] = value;
      values = next;
      if (change) save(change);
    },
  };
};

const facetChange = (
  suffix: string,
  before: unknown,
  after: unknown,
): UserPreferenceChange | undefined => {
  if (NAMED_LISTS.has(suffix)) {
    const entries = UserPreferenceChanges.betweenEntries(
      Array.isArray(before) ? before : [],
      Array.isArray(after) ? after : [],
    );
    return entries && { entries: { [suffix]: entries } };
  }
  if (JSON.stringify(before) === JSON.stringify(after)) return undefined;
  return after === undefined
    ? { unset: [suffix] }
    : { set: { [suffix]: after } };
};

/**
 * A whole table state as a change over what the server holds. A named list is
 * added to the server's: what it lacks may have been saved elsewhere since.
 */
const wholeStateChange = (
  state: Record<string, unknown>,
  saved: Record<string, unknown> = {},
): UserPreferenceChange | undefined =>
  DATA_TABLE_PERSISTED_SUFFIXES.reduce<UserPreferenceChange | undefined>(
    (change, suffix) =>
      UserPreferenceChanges.merge(
        change,
        facetChange(
          suffix,
          NAMED_LISTS.has(suffix) ? undefined : saved[suffix],
          state[suffix],
        ),
      ),
    undefined,
  );

const readUnsavedValue = (key: string): Record<string, unknown> | undefined => {
  const value = localStorageDataTableStorage.read(key, UNSAVED_VALUE_SUFFIX);
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
};

/**
 * What this browser still holds for `key` from before the table's state went
 * to the server: every facet a DataTable stores, read from `localStorage`.
 * `undefined` when there is none.
 */
export const legacyTableState = (
  key: string,
): Record<string, unknown> | undefined => {
  const found: Record<string, unknown> = {};
  for (const suffix of DATA_TABLE_PERSISTED_SUFFIXES) {
    const value = localStorageDataTableStorage.read(key, suffix);
    if (value !== undefined) found[suffix] = value;
  }
  return Object.keys(found).length > 0 ? found : undefined;
};

const forgetLegacyTableState = (key: string) => {
  for (const suffix of DATA_TABLE_PERSISTED_SUFFIXES) {
    localStorageDataTableStorage.write(key, suffix, undefined);
  }
};

export interface UserPreferenceStorage {
  /**
   * The storage to hand the table as `persistenceStorage`, once `ready`.
   */
  storage: DataTablePersistenceStorage;
  /**
   * Whether the preference has loaded, or failed to and fell back to
   * `localStorage`. Mount the table only then: it reads its state once, on
   * mount, and a table mounted before would open on its defaults. Once true
   * for a key it stays true for it, whatever the read does after.
   */
  ready: boolean;
}

/**
 * A DataTable's state kept in the signed-in user's preferences on the
 * server, under the table's `persistenceKey` (#Q4417), so it follows them to
 * another device.
 *
 * - **First paint.** The preference is read once per mount, before the table
 *   mounts (`ready`), so the table opens on the saved state with no flash of
 *   its defaults. No shared query cache: every mount reads the server, which
 *   is what picks up a change made on another device, and a cached copy
 *   could not come back over a newer write.
 * - **Writes** send what changed and leave the rest to the server, so a tab
 *   opened earlier never undoes what another one saved (#Q6381). They go
 *   through the key's {@link UserPreferenceOutbox}: after a short quiet, one
 *   at a time, and at once when the table goes away or the page is hidden.
 *   Until the server holds a change, a copy of it waits in this browser, so a
 *   reload or a closed tab that cancelled the save does not lose it: the next
 *   mount opens on it and saves it.
 * - **Carried over once.** A key never written on the server takes what this
 *   browser kept in `localStorage` under it and saves it. Whatever this
 *   browser kept is removed once the server holds the key, so it is never
 *   read again.
 * - **No session, or a failed read**: the table falls back to `localStorage`,
 *   exactly as without this hook, for as long as it stays mounted.
 *
 * Key the table on `key` too: the storage belongs to one key. An undefined
 * `key` (no project yet) reads nothing and is never `ready`.
 */
export const useUserPreferenceStorage = (
  key: string | undefined,
): UserPreferenceStorage => {
  const api = useClient<UserPreferenceController>();
  const query = useQuery<UserPreferenceResource>(
    {
      enabled: key !== undefined,
      // Once the table is mounted on what was read, a later read changes
      // nothing it shows: no refetch to unmount it for.
      refetchOnReconnect: false,
      refetchOnFocus: false,
      handler: async () => {
        // The save this browser just made, so the read sees it.
        await UserPreferenceOutbox.settled(key as string);
        return api.getMyPreference({ params: { key: key as string } });
      },
      // A failed read falls back to `localStorage`, below: nothing to toast.
      onError: () => {},
    },
    [api, key],
  );

  const loaded =
    key !== undefined && query.data !== undefined && query.data.key === key;
  const failed =
    key !== undefined && !loaded && !query.loading && query.error !== undefined;

  // Built once per key, the first render the read has settled, and kept: the
  // table reads it on mount, and nothing read after may replace it.
  const built = useRef<
    | {
        key: string;
        storage: DataTablePersistenceStorage;
        outbox?: UserPreferenceOutbox;
        carry?: UserPreferenceChange;
        copies?: UnsavedCopy[];
        legacy: boolean;
      }
    | undefined
  >(undefined);
  if (built.current && built.current.key !== key) built.current = undefined;
  if (!built.current && failed) {
    built.current = {
      key,
      storage: localStorageDataTableStorage,
      legacy: false,
    };
  }
  if (!built.current && loaded) {
    const saved = query.data?.value ?? undefined;
    const legacy = legacyTableState(key);
    const outbox = UserPreferenceOutbox.of(key, (change) =>
      api.changeMyPreference({ params: { key }, body: change }),
    );
    // What the server lacks: a change this browser made and never got saved
    // (the page went away first), or, for a key never written, what this
    // browser kept.
    const unsavedValue = readUnsavedValue(key);
    const copies = UserPreferenceOutbox.readUnsaved(key);
    const unsaved = [
      unsavedValue && wholeStateChange(unsavedValue, saved),
      ...copies.map((copy) => copy.change),
      outbox.unsaved(),
    ].reduce<UserPreferenceChange | undefined>(
      (older, newer) => UserPreferenceChanges.merge(older, newer),
      undefined,
    );
    const carry =
      unsaved ?? (saved || !legacy ? undefined : wholeStateChange(legacy));
    built.current = {
      key,
      storage: createUserPreferenceStorage(
        key,
        UserPreferenceChanges.apply(saved ?? {}, carry ?? {}),
        (change) => outbox.record(change),
      ),
      outbox,
      carry,
      copies,
      legacy: legacy !== undefined,
    };
  }
  const current = built.current;

  // The carry-over, once per key, after the render that read it, and before
  // any change the table makes after.
  const carried = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!current || carried.current === current.key) return;
    carried.current = current.key;
    const { key: carriedKey, outbox, carry, copies = [], legacy } = current;
    if (outbox && carry) {
      outbox.adopt(carry, copies);
      // Its place is taken by the copy the outbox keeps.
      localStorageDataTableStorage.write(
        carriedKey,
        UNSAVED_VALUE_SUFFIX,
        undefined,
      );
      // Forgotten once the server holds it: a failed carry leaves it for
      // the next visit.
      void outbox.flush().then((ok) => {
        if (ok && legacy) forgetLegacyTableState(carriedKey);
        return ok;
      });
    } else if (legacy) {
      // The server already held the key: what this browser kept is a
      // leftover from before, never read again.
      forgetLegacyTableState(carriedKey);
    }
  }, [current]);

  const outbox = current?.outbox;
  useEffect(() => {
    if (!outbox) return;
    const onHide = () => void outbox.flush();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") void outbox.flush();
    };
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", onHide);
      document.removeEventListener("visibilitychange", onVisibility);
      void outbox.flush();
    };
  }, [outbox]);

  return {
    storage: current?.storage ?? localStorageDataTableStorage,
    ready: current !== undefined,
  };
};
