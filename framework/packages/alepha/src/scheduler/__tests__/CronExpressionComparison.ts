import { parseCronExpression } from "cron-schedule";

import { CronExpression } from "../services/CronExpression.ts";

/**
 * Generated expressions and start dates, answered by `CronExpression` and by
 * `cron-schedule`, the library it replaced (#Q6384), in one time zone. Shared
 * by the Node.js and the Bun specs.
 */
export class CronExpressionComparison {
  /**
   * UTC, one hour in each hemisphere, half an hour, a whole day skipped (Apia,
   * 30 December 2011), and changes that follow Ramadan.
   */
  public static readonly ZONES = [
    "UTC",
    "Europe/Paris",
    "America/New_York",
    "Australia/Lord_Howe",
    "Pacific/Apia",
    "Africa/Casablanca",
  ];

  protected state = 6384;
  protected readonly zone: string;

  public constructor(zone: string) {
    this.zone = zone;
  }

  /**
   * Every disagreement, in words. `compared` counts the answers.
   */
  public run(expressions: number): { compared: number; differences: string[] } {
    const previous = process.env.TZ;
    process.env.TZ = this.zone;
    try {
      const differences: string[] = [];
      const changes = this.clockChanges();
      let compared = 0;
      for (let i = 0; i < expressions; i++) {
        const text = this.expression();
        const mine = this.attempt(() => new CronExpression(text));
        const library = this.attempt(() => parseCronExpression(text));
        if (!mine || !library) {
          if (mine || library) differences.push(`${text}: one refuses it`);
          continue;
        }
        for (let j = 0; j < 10; j++) {
          const from = this.start(changes);
          const answers = [
            ["next", mine.getNextDate(from), library.getNextDate(from)],
            ["previous", mine.getPrevDate(from), library.getPrevDate(from)],
            ["match", mine.matchDate(from), library.matchDate(from)],
          ] as const;
          for (const [question, own, theirs] of answers) {
            compared++;
            if (JSON.stringify(own) !== JSON.stringify(theirs)) {
              differences.push(
                `${text}, ${question} from ${from.toISOString()}: ${JSON.stringify(own)}, cron-schedule says ${JSON.stringify(theirs)}`,
              );
            }
          }
        }
      }
      return { compared, differences };
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  }

  protected attempt<T>(run: () => T): T | undefined {
    try {
      return run();
    } catch {
      return undefined;
    }
  }

  /**
   * The instants the zone's offset changes, to the quarter of an hour.
   */
  protected clockChanges(): number[] {
    const changes: number[] = [];
    let offset = new Date(Date.UTC(2011, 0, 1)).getTimezoneOffset();
    for (
      let at = Date.UTC(2011, 0, 1);
      at < Date.UTC(2028, 0, 1);
      at += 900_000
    ) {
      const now = new Date(at).getTimezoneOffset();
      if (now !== offset) {
        changes.push(at);
        offset = now;
      }
    }
    return changes;
  }

  /**
   * Four times in five, within an hour or a day of a clock change.
   */
  protected start(changes: number[]): Date {
    const from = new Date(
      changes.length > 0 && this.random() < 0.8
        ? this.pick(changes) +
            Math.floor(
              (this.random() - 0.5) * this.pick([7_200_000, 172_800_000]),
            )
        : Date.UTC(2011 + this.int(0, 16), this.int(0, 11), this.int(1, 28)) +
            this.int(0, 86_399_999),
    );
    if (this.random() < 0.6) from.setMilliseconds(0);
    if (this.random() < 0.3) from.setSeconds(0, 0);
    return from;
  }

  protected expression(): string {
    const fields = [
      this.field(0, 59),
      this.pick([this.field(0, 23), String(this.int(0, 4)), "*"]),
      this.pick(["*", this.dayOfMonth()]),
      this.pick(["*", "*", this.field(1, 12, ["JAN", "mar", "Oct"])]),
      this.pick(["*", this.field(0, 7, ["MON", "sun", "fri-sun", "sun-tue"])]),
    ];
    if (this.random() < 0.2) fields.unshift(this.field(0, 59));
    return fields.join(" ");
  }

  /**
   * Never past the 28th: every generated expression has a date.
   */
  protected dayOfMonth(): string {
    return this.field(1, 28);
  }

  protected field(min: number, max: number, names: string[] = []): string {
    const start = this.int(min, max);
    const end = this.int(start, max);
    return this.pick([
      "*",
      String(start),
      `*/${this.int(1, max)}`,
      `${start}-${end}`,
      `${start}-${end}/${this.int(1, 9)}`,
      `${start},${this.int(min, max)}`,
      ...names,
    ]);
  }

  protected int(min: number, max: number): number {
    return min + Math.floor(this.random() * (max - min + 1));
  }

  protected pick<T>(items: T[]): T {
    return items[Math.floor(this.random() * items.length)]!;
  }

  /**
   * mulberry32: the same expressions at every run.
   */
  protected random(): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
}
