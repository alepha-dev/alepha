import { type RegisteredDictionary, useI18n } from "../hooks/useI18n.ts";
import type { DictionaryEntry } from "../primitives/$dictionary.ts";
import type { I18nArgs, I18nSelector } from "../providers/I18nProvider.ts";

export type TranslateProps = TranslateBaseProps & I18nSelector;

export interface TranslateBaseProps {
  /**
   * Dictionary key to look up: the same key you would pass to `tr(...)`.
   */
  k: keyof RegisteredDictionary | (string & {});
  /**
   * Substitutions: positional for `$1`, `$2`, …, or named for `{name}`.
   */
  args?: I18nArgs;
  /**
   * Shown when the key is missing from every registered dictionary (otherwise
   * the raw key is rendered, matching `tr`'s behaviour).
   */
  fallback?: DictionaryEntry;
}

/**
 * Renders a translated dictionary entry as a reactive text node.
 *
 * `tr(...)` comes from the `useI18n()` hook, which can only be called inside a
 * component body. Use `<Translate>` wherever a *node* is expected instead: a
 * prop, a `children` slot, or route metadata such as a nav-shell `label`. Because it subscribes to
 * {@link useI18n} it re-renders on a language switch, unlike a string resolved
 * once at module/initialisation time.
 *
 * Sibling of {@link Localize}: `Localize` formats a value (number, date,
 * error); `Translate` looks up a key.
 *
 * @example
 * ```tsx
 * nav: { label: <Translate k="admin.nav.users" /> }
 * <Translate k="cart.items" count={count} fallback={{ one: "{count} item", other: "{count} items" }} />
 * ```
 */
export const Translate = (props: TranslateProps) => {
  const { tr } = useI18n();
  return (
    <>
      {tr(props.k, {
        args: props.args,
        default: props.fallback,
        ...(props.select !== undefined
          ? { select: props.select }
          : { count: props.count }),
      })}
    </>
  );
};

/**
 * Terse alias for {@link Translate}, handy in dense JSX such as nav labels.
 */
export const Tr = Translate;

export default Translate;
