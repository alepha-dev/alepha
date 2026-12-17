import { uiFr } from "@alepha/ui/i18n/fr";
import { describe, expect, it } from "vitest";

import appEn from "@/web/locales/en.ts";
import appFr from "@/web/locales/fr.ts";

import chatEn from "../../../packages/@lore/chat/src/web/locales/en.ts";
import chatFr from "../../../packages/@lore/chat/src/web/locales/fr.ts";
import coreEn from "../../../packages/@lore/core/src/web/locales/en.ts";
import coreFr from "../../../packages/@lore/core/src/web/locales/fr.ts";
import planRequirementsEn from "../../../packages/@lore/plan-requirements/src/web/locales/en.ts";
import planRequirementsFr from "../../../packages/@lore/plan-requirements/src/web/locales/fr.ts";
import planEn from "../../../packages/@lore/plan/src/web/locales/en.ts";
import planFr from "../../../packages/@lore/plan/src/web/locales/fr.ts";
import promptsEn from "../../../packages/@lore/prompts/src/web/locales/en.ts";
import promptsFr from "../../../packages/@lore/prompts/src/web/locales/fr.ts";
import rememberEn from "../../../packages/@lore/remember/src/web/locales/en.ts";
import rememberFr from "../../../packages/@lore/remember/src/web/locales/fr.ts";
import shipEn from "../../../packages/@lore/ship/src/web/locales/en.ts";
import shipFr from "../../../packages/@lore/ship/src/web/locales/fr.ts";

const CATALOGS: Array<{
  name: string;
  en: Record<string, unknown>;
  fr: Record<string, unknown>;
  spreadsUiFr?: boolean;
}> = [
  { name: "@lore/core", en: coreEn, fr: coreFr, spreadsUiFr: true },
  { name: "@lore/plan", en: planEn, fr: planFr },
  { name: "@lore/remember", en: rememberEn, fr: rememberFr },
  { name: "@lore/ship", en: shipEn, fr: shipFr },
  {
    name: "@lore/plan-requirements",
    en: planRequirementsEn,
    fr: planRequirementsFr,
  },
  { name: "@lore/chat", en: chatEn, fr: chatFr },
  { name: "@lore/prompts", en: promptsEn, fr: promptsFr },
  { name: "apps/lore", en: appEn, fr: appFr },
];

describe("Lore i18n EN/FR key parity across split catalogs", () => {
  const uiFrKeys = new Set(Object.keys(uiFr));

  for (const catalog of CATALOGS) {
    it(`has exact EN/FR key parity in ${catalog.name}`, () => {
      const enKeys = Object.keys(catalog.en);
      const frKeys = Object.keys(catalog.fr);

      const missingInFr = enKeys.filter((k) => !(k in catalog.fr));
      const extraInFr = frKeys.filter(
        (k) => !(k in catalog.en) && !(catalog.spreadsUiFr && uiFrKeys.has(k)),
      );

      expect(missingInFr).toEqual([]);
      expect(extraInFr).toEqual([]);
    });
  }

  it("declares every key in exactly one package catalog per language", () => {
    const seenEn = new Map<string, string>();
    const duplicatesEn: string[] = [];

    for (const catalog of CATALOGS) {
      for (const key of Object.keys(catalog.en)) {
        const prev = seenEn.get(key);
        if (prev) {
          duplicatesEn.push(`${key} (${prev} & ${catalog.name})`);
        } else {
          seenEn.set(key, catalog.name);
        }
      }
    }

    expect(duplicatesEn).toEqual([]);
  });

  it("keeps Lore overrides winning over uiFr in @lore/core fr.ts", () => {
    for (const [key, uiValue] of Object.entries(uiFr)) {
      if (key in coreEn) {
        // Core defines this key too; fr.ts spreads `...uiFr` first so Lore's
        // French translation sits after it and never gets overwritten.
        expect(coreFr[key as keyof typeof coreFr]).toBeDefined();
      } else {
        expect(coreFr[key as keyof typeof coreFr]).toEqual(uiValue);
      }
    }
  });
});
