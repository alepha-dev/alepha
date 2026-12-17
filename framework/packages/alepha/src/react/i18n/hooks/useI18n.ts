import { useInject, useStore } from "alepha/react";

import type {
  DictionaryEntry,
  DictionaryPrimitive,
} from "../primitives/$dictionary.ts";
import { I18nProvider } from "../providers/I18nProvider.ts";

/**
 * The app's canonical dictionaries, registered once so bare `useI18n()` and
 * `I18nProvider` are typed without a type argument at every call site.
 *
 * Each entry is a single canonical dictionary - either a
 * {@link DictionaryPrimitive} (e.g. `CoreI18n["en"]`) or a plain catalog
 * record (`typeof en`, imported with `import type` so lazy chunks stay
 * separate). Never register a whole `I18n` service class (`en` + `fr`),
 * because intersecting non-canonical catalogs can widen keys or collapse
 * literal entries to `never`.
 *
 * Nothing registered keeps untyped `string` keys (suitable for libraries and
 * shared components).
 *
 * @example
 * ```ts
 * import type coreEn from "./locales/en.ts";
 *
 * declare module "alepha/react/i18n" {
 *   interface Dictionaries {
 *     core: typeof coreEn;
 *   }
 * }
 *
 * const { tr } = useI18n();
 * tr("home.title"); // typed
 * ```
 */
export interface Dictionaries {}

/**
 * Unwrap one registered entry - either a {@link DictionaryPrimitive} or a
 * plain catalog record - to its translation record.
 */
export type DictionaryEntries<T> =
  T extends DictionaryPrimitive<infer U>
    ? U
    : T extends Readonly<Record<string, DictionaryEntry>>
      ? T
      : never;

/**
 * A union of dictionary maps intersected into one map holding every key.
 */
export type DictionaryIntersection<U> = (
  U extends any ? (arg: U) => void : never
) extends (arg: infer I) => void
  ? I
  : never;

/**
 * The merged dictionary a registry describes: every entry's keys together, or
 * `Record<string, DictionaryEntry>` when the registry is empty.
 * {@link RegisteredDictionary} applies it to {@link Dictionaries}.
 */
export type DictionaryOf<TRegistry> = keyof TRegistry extends never
  ? Record<string, DictionaryEntry>
  : DictionaryIntersection<
      {
        [K in keyof TRegistry]: DictionaryEntries<TRegistry[K]>;
      }[keyof TRegistry]
    >;

/**
 * The registered dictionary map merged from {@link Dictionaries}.
 */
export type RegisteredDictionary = DictionaryOf<Dictionaries>;

/**
 * Synthetic single-dictionary service shape backed by a registry's merged
 * dictionary. {@link RegisteredI18nService} applies it to
 * {@link Dictionaries}.
 */
export type I18nServiceOf<TRegistry> = {
  readonly default: DictionaryPrimitive<
    DictionaryOf<TRegistry> extends Record<string, DictionaryEntry>
      ? DictionaryOf<TRegistry>
      : Record<string, DictionaryEntry>
  >;
};

/**
 * Synthetic single-dictionary service shape backed by
 * {@link RegisteredDictionary}, used as the default type argument for
 * {@link useI18n} and {@link I18nProvider}.
 */
export type RegisteredI18nService = I18nServiceOf<Dictionaries>;

/**
 * Hook to access the i18n service.
 *
 * Without type arguments, `tr()` is typed against every dictionary registered
 * in {@link Dictionaries} (retaining `| (string & {})` for dynamic and
 * library keys). Passing `<Service, "en">` selects one dictionary explicitly.
 */
export const useI18n = <
  S extends object = RegisteredI18nService,
  K extends keyof ServiceDictionary<S> = keyof ServiceDictionary<S>,
>(): I18nProvider<S, K> => {
  useStore("alepha.react.i18n.lang");
  return useInject(I18nProvider<S, K>);
};

export type ServiceDictionary<T extends object> = {
  [K in keyof T]: T[K] extends DictionaryPrimitive<infer U> ? U : never;
};
