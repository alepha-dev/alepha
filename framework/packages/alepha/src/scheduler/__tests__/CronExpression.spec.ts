import { afterEach, describe, it } from "vitest";

import { CronExpression } from "../index.ts";
import { CronExpressionComparison } from "./CronExpressionComparison.ts";

const timeZone = process.env.TZ;

describe("CronExpression", () => {
  afterEach(() => {
    if (timeZone === undefined) delete process.env.TZ;
    else process.env.TZ = timeZone;
  });

  const next = (expression: string, from: string) =>
    new CronExpression(expression).getNextDate(new Date(from)).toISOString();
  const previous = (expression: string, from: string) =>
    new CronExpression(expression).getPrevDate(new Date(from)).toISOString();

  it("finds the next dates and the previous one, never the start itself", ({
    expect,
  }) => {
    process.env.TZ = "UTC";
    const quarter = new CronExpression("*/15 * * * *");
    const from = new Date("2026-12-31T23:30:00.000Z");
    expect(quarter.getNextDates(3, from).map((d) => d.toISOString())).toEqual([
      "2026-12-31T23:45:00.000Z",
      "2027-01-01T00:00:00.000Z",
      "2027-01-01T00:15:00.000Z",
    ]);
    expect(quarter.getPrevDate(from).toISOString()).toBe(
      "2026-12-31T23:15:00.000Z",
    );
    // The second it is inside of has begun.
    expect(previous("*/15 * * * *", "2026-12-31T23:30:00.001Z")).toBe(
      "2026-12-31T23:30:00.000Z",
    );
    expect(next("0 0 29 2 *", "2026-01-01T00:00:00Z")).toBe(
      "2028-02-29T00:00:00.000Z",
    );
    // 2100 is no leap year.
    expect(next("0 0 29 2 *", "2096-03-01T00:00:00Z")).toBe(
      "2104-02-29T00:00:00.000Z",
    );
  });

  it("reads names, lists, ranges, steps, 7 for Sunday, nicknames and seconds", ({
    expect,
  }) => {
    process.env.TZ = "UTC";
    const from = "2026-12-25T12:00:00Z"; // a Friday
    const cases: Record<string, string> = {
      "0 0 * * SUN": "2026-12-27T00:00:00.000Z",
      "0 0 * * 7": "2026-12-27T00:00:00.000Z",
      "0 0 * * 0": "2026-12-27T00:00:00.000Z",
      "0 0 * * mon-wed": "2026-12-28T00:00:00.000Z",
      "0 0 * * sun-mon": "2026-12-27T00:00:00.000Z",
      "0 0 1 feb,Mar *": "2027-02-01T00:00:00.000Z",
      "0 9-17/4 * * *": "2026-12-25T13:00:00.000Z",
      "30 5 12 * * *": "2026-12-25T12:05:30.000Z",
      "@hourly": "2026-12-25T13:00:00.000Z",
      "@daily": "2026-12-26T00:00:00.000Z",
      "@weekly": "2026-12-27T00:00:00.000Z",
      "@Monthly": "2027-01-01T00:00:00.000Z",
      "@yearly": "2027-01-01T00:00:00.000Z",
      // The 28th or a Saturday, whichever comes first.
      "0 0 28 * 6": "2026-12-26T00:00:00.000Z",
      // Not every 15 minutes from 0.
      "0/15 * * * *": "2026-12-25T13:00:00.000Z",
    };
    for (const [expression, expected] of Object.entries(cases)) {
      expect({ expression, next: next(expression, from) }).toEqual({
        expression,
        next: expected,
      });
    }
  });

  it("needs both day fields to match when one starts with `*`, as cron(8)", ({
    expect,
  }) => {
    process.env.TZ = "UTC";
    const days = (expression: string, from: string) =>
      new CronExpression(expression)
        .getNextDates(3, new Date(from))
        .map((date) => date.toISOString().slice(0, 10));
    // Sundays that are the 1st, 11th, 21st or 31st.
    expect(days("0 0 */10 * sun", "2011-07-12T00:00:00Z")).toEqual([
      "2011-07-31",
      "2011-08-21",
      "2011-09-11",
    ]);
    // The 13th and 14th that are a Sunday, Tuesday, Thursday or Saturday.
    expect(days("0 0 13,14 * */2", "2026-12-01T00:00:00Z")).toEqual([
      "2026-12-13",
      "2027-01-14",
      "2027-02-13",
    ]);
    // 29 February is a Sunday every 28 years, and 40 across 2100.
    expect(days("0 0 29 2 */7", "2032-03-01T00:00:00Z")).toEqual([
      "2060-02-29",
      "2088-02-29",
      "2128-02-29",
    ]);
    // Neither starts with `*`: every day of the month is enough by itself.
    expect(days("0 0 1-31 * sun", "2026-12-25T00:00:00Z")).toEqual([
      "2026-12-26",
      "2026-12-27",
      "2026-12-28",
    ]);
  });

  it("splits the fields on any white space", ({ expect }) => {
    process.env.TZ = "UTC";
    expect(next("0\t12\n* * *", "2026-12-25T00:00:00Z")).toBe(
      "2026-12-25T12:00:00.000Z",
    );
  });

  it("matches a five-field expression at second 0 only", ({ expect }) => {
    process.env.TZ = "UTC";
    const five = new CronExpression("5 12 * * *");
    expect(five.matchDate(new Date("2026-12-25T12:05:00Z"))).toBe(true);
    expect(five.matchDate(new Date("2026-12-25T12:05:00.900Z"))).toBe(true);
    expect(five.matchDate(new Date("2026-12-25T12:05:01Z"))).toBe(false);
    expect(five.matchDate(new Date("2026-12-25T13:05:00Z"))).toBe(false);
    const six = new CronExpression("10 5 12 * * *");
    expect(six.matchDate(new Date("2026-12-25T12:05:10Z"))).toBe(true);
    expect(six.matchDate(new Date("2026-12-25T12:05:00Z"))).toBe(false);
  });

  it("runs once at the end of the skipped hour, unless it runs every hour", ({
    expect,
  }) => {
    // 02:00 becomes 03:00 at 01:00Z on 29 March 2026.
    process.env.TZ = "Europe/Paris";
    expect(next("30 2 * * *", "2026-03-28T12:00:00Z")).toBe(
      "2026-03-29T01:00:00.000Z",
    );
    expect(next("30 2 * * *", "2026-03-29T01:00:00Z")).toBe(
      "2026-03-30T00:30:00.000Z",
    );
    expect(previous("30 2 * * *", "2026-03-29T12:00:00Z")).toBe(
      "2026-03-29T01:00:00.000Z",
    );
    expect(next("30 * * * *", "2026-03-29T00:30:00Z")).toBe(
      "2026-03-29T01:30:00.000Z",
    );
    expect(previous("30 * * * *", "2026-03-29T01:30:00Z")).toBe(
      "2026-03-29T00:30:00.000Z",
    );
  });

  it("runs in the first pass of the repeated hour, and in both when it runs every hour", ({
    expect,
  }) => {
    // 03:00 becomes 02:00 at 01:00Z on 25 October 2026.
    process.env.TZ = "Europe/Paris";
    expect(next("30 2 * * *", "2026-10-24T12:00:00Z")).toBe(
      "2026-10-25T00:30:00.000Z",
    );
    expect(next("30 2 * * *", "2026-10-25T00:30:00Z")).toBe(
      "2026-10-26T01:30:00.000Z",
    );
    expect(previous("30 2 * * *", "2026-10-25T12:00:00Z")).toBe(
      "2026-10-25T00:30:00.000Z",
    );
    expect(previous("30 2 * * *", "2026-10-25T01:10:00Z")).toBe(
      "2026-10-25T00:30:00.000Z",
    );
    expect(next("30 * * * *", "2026-10-25T00:30:00Z")).toBe(
      "2026-10-25T01:30:00.000Z",
    );
    expect(previous("30 * * * *", "2026-10-25T01:30:00Z")).toBe(
      "2026-10-25T00:30:00.000Z",
    );
  });

  it("refuses a date that never comes instead of looking forever", ({
    expect,
  }) => {
    const never = new CronExpression("0 0 31 2 *");
    expect(() => never.getNextDate()).toThrow(/No valid next date/);
    expect(() => never.getPrevDate()).toThrow(/No valid previous date/);
    expect(() => never.getNextDate(new Date(Number.NaN))).toThrow(/Invalid/);
  });

  it("says what is wrong with an expression", ({ expect }) => {
    const refusals: Record<string, RegExp> = {
      "* * * *": /expected 5 or 6 elements/,
      constructor: /expected 5 or 6 elements/,
      "61 * * * *": /61 is outside of 0 - 59/,
      "* * 0 * *": /0 is outside of 1 - 31/,
      "* * * * fun": /fun is not a value/,
      "* * * * MON,": /Failed to parse/,
      "* 9-5 * * *": /9-5: Invalid range/,
      "*/0 * * * *": /step must be greater than 0/,
      "*/x * * * *": /Failed to parse \*\/x/,
    };
    for (const [expression, message] of Object.entries(refusals)) {
      expect(() => new CronExpression(expression)).toThrow(message);
    }
  });

  for (const zone of CronExpressionComparison.ZONES) {
    it(`answers as cron-schedule around every clock change (${zone})`, ({
      expect,
    }) => {
      const { compared, differences } = new CronExpressionComparison(zone).run(
        1500,
      );
      expect(differences).toEqual([]);
      expect(compared).toBeGreaterThan(30_000);
    });
  }
});
