import { describe, expect, it } from "bun:test";

import { CronExpressionComparison } from "./CronExpressionComparison.ts";

describe("CronExpression on Bun", () => {
  for (const zone of CronExpressionComparison.ZONES) {
    it(`answers as cron-schedule around every clock change (${zone})`, () => {
      const { compared, differences } = new CronExpressionComparison(zone).run(
        1500,
      );
      expect(differences).toEqual([]);
      expect(compared).toBeGreaterThan(30_000);
    });
  }
});
