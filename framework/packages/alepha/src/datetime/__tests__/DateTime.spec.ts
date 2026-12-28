import { Alepha } from "alepha";
import { describe, expect, it } from "vitest";

import { DateTime, DateTimeProvider } from "../providers/DateTimeProvider.ts";

describe("DateTime value class", () => {
  const create = () => {
    const alepha = Alepha.create();
    return alepha.inject(DateTimeProvider);
  };

  const iso = "2026-03-15T12:30:45.123Z";

  it("should add and subtract with number + unit", () => {
    const time = create();
    const date = time.utc(iso);

    expect(date.add(90, "minute").toISOString()).toBe(
      "2026-03-15T14:00:45.123Z",
    );
    expect(date.subtract(45, "second").toISOString()).toBe(
      "2026-03-15T12:30:00.123Z",
    );
  });

  it("should add a Duration of days as that many days, never as months", () => {
    const time = create();
    const days = (n: number) => time.duration([n, "days"]);

    // Across a month of 31 days, then across February.
    const december = time.utc("2026-12-28T12:00:00.000Z");
    const february = time.utc("2027-02-01T12:00:00.000Z");
    expect(december.add(days(31)).toISOString()).toBe(
      "2027-01-28T12:00:00.000Z",
    );
    expect(february.add(days(31)).toISOString()).toBe(
      "2027-03-04T12:00:00.000Z",
    );
    expect(february.subtract(days(31)).toISOString()).toBe(
      "2027-01-01T12:00:00.000Z",
    );
    expect(december.add(days(400)).diff(december, "day")).toBe(400);
    expect(
      december.add(time.duration(31 * 86_400_000 + 1500)).toISOString(),
    ).toBe("2027-01-28T12:00:01.500Z");
  });

  it("should add a Duration of months or years on the calendar", () => {
    const time = create();
    const date = time.utc("2027-02-01T12:00:00.000Z");
    const month = time.duration([1, "month"]);

    expect(date.add(month).toISOString()).toBe("2027-03-01T12:00:00.000Z");
    expect(date.subtract(time.duration(month)).toISOString()).toBe(
      "2027-01-01T12:00:00.000Z",
    );
    expect(date.add(time.duration([1, "year"])).toISOString()).toBe(
      "2028-02-01T12:00:00.000Z",
    );
  });

  it("should add and subtract with a Duration", () => {
    const time = create();
    const date = time.utc(iso);
    const twoHours = time.duration([2, "hour"]);

    expect(date.add(twoHours).toISOString()).toBe("2026-03-15T14:30:45.123Z");
    expect(date.subtract(twoHours).toISOString()).toBe(
      "2026-03-15T10:30:45.123Z",
    );
  });

  it("should be immutable", () => {
    const time = create();
    const date = time.utc(iso);

    const later = date.add(1, "day");

    expect(later).not.toBe(date);
    expect(date.toISOString()).toBe(iso);
  });

  it("should compute startOf and endOf", () => {
    const time = create();
    const date = time.utc(iso);

    expect(date.startOf("day").toISOString()).toBe("2026-03-15T00:00:00.000Z");
    expect(date.endOf("hour").toISOString()).toBe("2026-03-15T12:59:59.999Z");
  });

  it("should compare with isAfter, isBefore and isSame", () => {
    const time = create();
    const date = time.utc(iso);

    expect(date.isAfter("2026-03-14T00:00:00Z")).toBe(true);
    expect(date.isBefore("2026-03-16T00:00:00Z")).toBe(true);
    expect(date.isSame("2026-03-15T23:59:00Z", "day")).toBe(true);
    expect(date.isSame("2026-03-16T00:00:00Z", "day")).toBe(false);
    expect(date.isSame(date)).toBe(true);
  });

  it("should diff in the requested unit", () => {
    const time = create();
    const date = time.utc(iso);

    expect(date.diff("2026-03-15T10:30:45.123Z", "hour")).toBe(2);
    expect(date.diff(date.add(30, "minute"), "minute")).toBe(-30);
  });

  it("should serialize consistently", () => {
    const time = create();
    const date = time.utc(iso);

    expect(date.toJSON()).toBe(iso);
    expect(date.toString()).toBe(iso);
    expect(date.toISOString()).toBe(iso);
    expect(date.valueOf()).toBe(Date.parse(iso));
    expect(date.unix()).toBe(Math.floor(Date.parse(iso) / 1000));
    expect(date.toDate()).toBeInstanceOf(Date);
  });

  it("should identify DateTime instances", () => {
    const time = create();
    const date = time.of(iso);

    expect(time.isDateTime(date)).toBe(true);
    expect(time.isDateTime(new Date())).toBe(false);
    expect(time.isDateTime(iso)).toBe(false);
  });

  it("should return the same instance from of() for DateTime input", () => {
    const time = create();
    const date = time.of(iso);

    expect(time.of(date)).toBe(date);
    expect(date).toBeInstanceOf(DateTime);
  });
});

describe("Duration value class", () => {
  const create = () => {
    const alepha = Alepha.create();
    return alepha.inject(DateTimeProvider);
  };

  it("should convert between units", () => {
    const time = create();
    const duration = time.duration([90, "minute"]);

    expect(duration.asMilliseconds()).toBe(5_400_000);
    expect(duration.asSeconds()).toBe(5400);
    expect(duration.asMinutes()).toBe(90);
    expect(duration.asHours()).toBe(1.5);
    expect(duration.as("hour")).toBe(1.5);
  });

  it("should build from a bare number of milliseconds", () => {
    const time = create();

    expect(time.duration(1500).asMilliseconds()).toBe(1500);
    expect(time.duration(2, "minute").asSeconds()).toBe(120);
  });

  it("should convert days and serialize to ISO", () => {
    const time = create();
    const duration = time.duration([36, "hour"]);

    expect(duration.asDays()).toBe(1.5);
    expect(time.duration([90, "second"]).toISOString()).toBe("PT1M30S");
  });
});
