import {
  type DataTablePersistenceStorage,
  readPersisted,
  writePersisted,
} from "./dataTablePersistence.ts";

/**
 * A set of filters the reader kept under a name.
 */
export interface DataTableSavedFilterSet {
  name: string;
  /**
   * The filter values, by filter key, operator keys included. Written by the
   * table as it was then: read through `reconcilePersistedFilters`.
   */
  values: Record<string, unknown>;
}

/**
 * The longest name a set is saved under.
 */
export const SAVED_FILTERS_NAME_MAX = 60;

/**
 * How many sets one table keeps, and how many bytes of JSON they hold
 * together. A storage may keep a table's whole state in one small value (a
 * user's preferences on a server): past its limit, nothing the table
 * remembers would be saved any more.
 */
export const SAVED_FILTERS_MAX = 20;
export const SAVED_FILTERS_MAX_BYTES = 8 * 1024;

const SUFFIX = "savedFilters";

/**
 * The sets kept under `key`, the oldest first. Anything stored that is not
 * one is left out.
 */
export const readSavedFilters = (
  key: string,
  storage?: DataTablePersistenceStorage,
): DataTableSavedFilterSet[] => {
  const stored = readPersisted<unknown>(key, SUFFIX, storage);
  if (!Array.isArray(stored)) return [];
  return stored.filter(
    (set): set is DataTableSavedFilterSet =>
      typeof set?.name === "string" &&
      typeof set.values === "object" &&
      set.values !== null &&
      !Array.isArray(set.values),
  );
};

export const writeSavedFilters = (
  key: string,
  sets: DataTableSavedFilterSet[],
  storage?: DataTablePersistenceStorage,
): void => writePersisted(key, SUFFIX, sets, storage);

/**
 * The sets with one more, which replaces the one already under its name.
 */
export const withSavedFilters = (
  sets: DataTableSavedFilterSet[],
  set: DataTableSavedFilterSet,
): DataTableSavedFilterSet[] =>
  sets.some((it) => it.name === set.name)
    ? sets.map((it) => (it.name === set.name ? set : it))
    : [...sets, set];

/**
 * Whether a table may keep these sets.
 */
export const savedFiltersFit = (sets: DataTableSavedFilterSet[]): boolean =>
  sets.length <= SAVED_FILTERS_MAX &&
  new TextEncoder().encode(JSON.stringify(sets)).length <=
    SAVED_FILTERS_MAX_BYTES;
