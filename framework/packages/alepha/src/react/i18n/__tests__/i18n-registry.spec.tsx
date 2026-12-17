import { describe, expect, expectTypeOf, it } from "vitest";

import type {
  DictionaryOf,
  I18nServiceOf,
  RegisteredDictionary,
} from "../hooks/useI18n.ts";
import {
  $dictionary,
  type DictionaryEntry,
} from "../primitives/$dictionary.ts";
import type { I18nProvider } from "../providers/I18nProvider.ts";

/**
 * The dictionary registry (#Q5454): an app registers each package's canonical
 * dictionary once, and bare `useI18n()` / `I18nProvider` are typed with no
 * type argument.
 *
 * Nothing here augments `Dictionaries` itself: an augmentation in a spec is
 * global to the program and would type every bare `useI18n()` in the framework
 * against this file's keys. `DictionaryOf` / `I18nServiceOf` are what
 * `RegisteredDictionary` / `RegisteredI18nService` apply to `Dictionaries`, so
 * these tests exercise them on local registries instead.
 */
const coreEn = {
  "app.title": "App",
  "greeting.user": "Hello {name}",
  "files.count": {
    one: "{count} file by {owner}",
    other: "{count} files",
  },
} as const;

class FeatureI18n {
  en = $dictionary({
    lazy: async () => ({
      default: {
        "feature.title": "Feature",
        "feature.welcome": "Welcome {user} to {team}",
      } as const,
    }),
  });
}

type LocalRegistry = {
  core: typeof coreEn;
  feature: FeatureI18n["en"];
};

type LocalProvider = I18nProvider<I18nServiceOf<LocalRegistry>>;

describe("the dictionary registry, at the type level", () => {
  it("stays untyped while nothing is registered", () => {
    expectTypeOf<DictionaryOf<{}>>().toEqualTypeOf<
      Record<string, DictionaryEntry>
    >();
    // The framework's own program registers nothing.
    expectTypeOf<RegisteredDictionary>().toEqualTypeOf<
      Record<string, DictionaryEntry>
    >();
  });

  it("merges keys from both plain catalogs and DictionaryPrimitive entries", () => {
    type Keys = keyof DictionaryOf<LocalRegistry>;
    expectTypeOf<Keys>().toEqualTypeOf<
      | "app.title"
      | "greeting.user"
      | "files.count"
      | "feature.title"
      | "feature.welcome"
    >();
  });

  it("checks {name} placeholders across merged as const dictionaries", () => {
    const check = (i18n: LocalProvider) => {
      void i18n.tr("app.title");
      void i18n.tr("feature.title");
      void i18n.tr("greeting.user", { args: { name: "Ada" } });
      void i18n.tr("files.count", { count: 1, args: { owner: "Ada" } });
      void i18n.tr("feature.welcome", {
        args: { user: "Ada", team: "Core" },
      });

      // @ts-expect-error `name` is required by core's `greeting.user`
      void i18n.tr("greeting.user", { args: {} });
      // @ts-expect-error `nmae` is misspelled
      void i18n.tr("greeting.user", { args: { nmae: "Ada" } });
      // @ts-expect-error `owner` is required by the `one` variant
      void i18n.tr("files.count", { count: 1, args: {} });
      // @ts-expect-error `team` is missing on feature's `feature.welcome`
      void i18n.tr("feature.welcome", { args: { user: "Ada" } });
    };
    expect(check).toBeTypeOf("function");
  });

  it("retains | (string & {}) for library and dynamic keys", () => {
    const check = (i18n: LocalProvider, dynamicKey: string) => {
      void i18n.tr(dynamicKey);
      void i18n.tr("ui.dialog.cancel", { default: "Cancel" });
      void i18n.tr(`status.${dynamicKey}`);
    };
    expect(check).toBeTypeOf("function");
  });

  it("keeps explicit I18nProvider<S, K> and I18nProvider<any, any> working", () => {
    const check = (
      explicit: I18nProvider<FeatureI18n, "en">,
      untyped: I18nProvider<any, any>,
      bare: I18nProvider,
    ) => {
      void explicit.tr("feature.title");
      void explicit.tr("feature.welcome", {
        args: { user: "Ada", team: "Core" },
      });
      // @ts-expect-error `team` is missing on explicit dictionary
      void explicit.tr("feature.welcome", { args: { user: "Ada" } });

      void untyped.tr("any.key", { args: { whatever: 1 } });
      void bare.tr("any.key", { args: { whatever: 1 } });
    };
    expect(check).toBeTypeOf("function");
  });
});
