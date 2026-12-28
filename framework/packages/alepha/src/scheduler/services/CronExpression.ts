import { AlephaError } from "alepha";

/**
 * A parsed cron expression: its next dates, its previous date, and whether a
 * date matches it.
 *
 * Five fields (minute, hour, day of the month, month, day of the week), or six
 * with the seconds first. A field takes `*`, a value, a list, a range, a step
 * over a range (`8-18/2`) or over `*`, and the names `JAN` to `DEC` and `MON`
 * to `SUN`. `7` is Sunday too. `@yearly`, `@annually`, `@monthly`, `@weekly`,
 * `@daily`, `@hourly` and `@minutely` stand for the whole expression.
 *
 * With a day of the month AND a day of the week, a date matching either runs,
 * unless one of the two starts with `*`: then a date must match both, as in
 * cron(8). So `0 0 13 * fri` runs on every 13th and every Friday, while a step
 * of 2 over `*` beside `fri` runs on the Fridays that are an odd day.
 *
 * Times are the process's local time. When its clock changes:
 *
 * - An expression naming hours runs once at the end of the skipped hour when
 *   it was due inside it, and only the first time in the repeated hour.
 * - One that matches every hour follows real time: nothing for the skipped
 *   hour, and both passes of the repeated one.
 */
export class CronExpression {
  protected static readonly SECOND = 1000;
  protected static readonly DAY = 86_400_000;
  /**
   * How far a date is looked for. 29 February on a given weekday comes every
   * 28 years, and at most 40 across a century that is not a leap year.
   */
  protected static readonly MAX_DAYS = 366 * 40;

  protected static readonly NICKNAMES: Record<string, string> = {
    "@yearly": "0 0 1 1 *",
    "@annually": "0 0 1 1 *",
    "@monthly": "0 0 1 * *",
    "@weekly": "0 0 * * 0",
    "@daily": "0 0 * * *",
    "@hourly": "0 * * * *",
    "@minutely": "* * * * *",
  };

  protected static readonly FIELDS: CronField[] = [
    { min: 0, max: 59 },
    { min: 0, max: 59 },
    { min: 0, max: 23 },
    { min: 1, max: 31 },
    {
      min: 1,
      max: 12,
      names: "jan feb mar apr may jun jul aug sep oct nov dec".split(" "),
    },
    // `sun` is 7, which the constructor folds onto 0.
    { min: 0, max: 7, names: "mon tue wed thu fri sat sun".split(" ") },
  ];

  /**
   * The seconds, minutes and hours allowed, in ascending order.
   */
  protected readonly times: [number[], number[], number[]];
  protected readonly days: Set<number>;
  protected readonly months: Set<number>;
  protected readonly weekdays: Set<number>;
  /**
   * Whether a date matching either day field runs, rather than both.
   */
  protected readonly eitherDay: boolean;

  /**
   * Throws, saying what is wrong, when the expression does not parse. A date
   * that never comes, such as 31 February, parses: `getNextDate` refuses it.
   */
  public constructor(expression: string) {
    const nickname = expression.toLowerCase();
    const text = Object.hasOwn(CronExpression.NICKNAMES, nickname)
      ? CronExpression.NICKNAMES[nickname]
      : expression;
    const fields = text.split(/\s+/).filter((field) => field !== "");
    if (fields.length < 5 || fields.length > 6) {
      throw new AlephaError(
        "Invalid cron expression: expected 5 or 6 elements.",
      );
    }
    if (fields.length === 5) {
      fields.unshift("0");
    }
    const [seconds, minutes, hours, days, months, weekdays] = fields.map(
      (field, i) => this.parseField(field, CronExpression.FIELDS[i]),
    );
    const ascending = (values: Set<number>) =>
      [...values].sort((a, b) => a - b);
    this.times = [ascending(seconds), ascending(minutes), ascending(hours)];
    this.days = days;
    this.months = months;
    this.weekdays = new Set([...weekdays].map((day) => day % 7));
    this.eitherDay = !fields[3].startsWith("*") && !fields[5].startsWith("*");
  }

  /**
   * The first date after `from`, now when it is left out.
   */
  public getNextDate(from: Date = new Date()): Date {
    return new Date(this.find(1, this.instantOf(from)));
  }

  /**
   * The next `amount` dates after `from`, in order.
   */
  public getNextDates(amount: number, from: Date = new Date()): Date[] {
    const dates: Date[] = [];
    let last = from;
    for (let i = 0; i < amount; i++) {
      last = this.getNextDate(last);
      dates.push(last);
    }
    return dates;
  }

  /**
   * The last date before `from`, now when it is left out.
   */
  public getPrevDate(from: Date = new Date()): Date {
    // Dates fall on whole seconds: the second `from` is inside of has begun,
    // so it counts.
    const { SECOND } = CronExpression;
    const start = Math.ceil(this.instantOf(from) / SECOND) * SECOND;
    return new Date(this.find(-1, start));
  }

  /**
   * Whether the date's second is one the expression names. A five-field
   * expression matches only at second 0.
   */
  public matchDate(date: Date): boolean {
    const wall = this.wallOf(this.instantOf(date));
    const at = new Date(wall);
    return (
      this.matchesDay(wall) &&
      this.times[0].includes(at.getUTCSeconds()) &&
      this.times[1].includes(at.getUTCMinutes()) &&
      this.times[2].includes(at.getUTCHours())
    );
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Parsing

  protected parseField(text: string, field: CronField): Set<number> {
    const values = new Set<number>();
    for (const item of text.split(",")) {
      const { start, end, step } = this.parseRange(item, field);
      for (let value = start; value <= end; value += step) {
        values.add(value);
      }
    }
    return values;
  }

  protected parseRange(
    item: string,
    field: CronField,
  ): { start: number; end: number; step: number } {
    const range = /^(?:\*|([0-9a-z]+)-([0-9a-z]+))(?:\/([0-9]+))?$/i.exec(item);
    if (!range) {
      const value = this.parseValue(item, item, field);
      return { start: value, end: value, step: 1 };
    }
    const [, first, last] = range;
    let start = first ? this.parseValue(first, item, field) : field.min;
    const end = last ? this.parseValue(last, item, field) : field.max;
    // `sun-tue`: Sunday reads as 7, and opens a range as 0.
    if (field.max === 7 && start === 7 && end !== 7) {
      start = 0;
    }
    if (start > end) {
      throw new AlephaError(
        `Failed to parse ${item}: Invalid range (start: ${start}, end: ${end}).`,
      );
    }
    const step = range[3] === undefined ? 1 : Number(range[3]);
    if (step < 1) {
      throw new AlephaError(
        `Failed to parse ${item}: the step must be greater than 0.`,
      );
    }
    return { start, end, step };
  }

  protected parseValue(text: string, item: string, field: CronField): number {
    const name = field.names?.indexOf(text.toLowerCase()) ?? -1;
    // `parseInt` stops at the first character that is no digit, so `0/15` is
    // 0, not "every 15 from 0". It always was: reading it as a step now would
    // change when a running app's jobs run.
    const value = name >= 0 ? name + 1 : Number.parseInt(text, 10);
    if (Number.isNaN(value)) {
      throw new AlephaError(`Failed to parse ${item}: ${text} is not a value.`);
    }
    if (value < field.min || value > field.max) {
      throw new AlephaError(
        `Failed to parse ${item}: ${text} is outside of ${field.min} - ${field.max}.`,
      );
    }
    return value;
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Searching
  //
  // An INSTANT is a real moment, in epoch milliseconds. A WALL time is what the
  // clock on the wall shows, written as the UTC instant that reads the same: it
  // is counted in days of 24 hours whatever the zone does. The expression is
  // searched in wall times, and each one found is then placed in real time,
  // where a clock change makes it happen twice or never.

  /**
   * The closest instant strictly after (`dir` 1) or before (`dir` -1) `from`.
   */
  protected find(dir: 1 | -1, from: number): number {
    const isBeyond = (instant: number) => (instant - from) * dir > 0;
    const repeated = this.findInOtherPass(dir, from);
    let wall = this.wallOf(from);
    while (true) {
      wall = this.findWall(dir, wall);
      let instants = this.instantsOf(wall);
      if (instants.length === 0) {
        const change = this.endOfSkippedPeriod(wall);
        if (!this.everyHour) {
          instants = [change];
        }
        // On to the other side of the skipped period, whose every second
        // would lead here again.
        const edge =
          dir === 1
            ? this.wallOf(change) - CronExpression.SECOND
            : this.wallOf(change - 1) + 1;
        wall = dir === 1 ? Math.max(wall, edge) : Math.min(wall, edge);
      } else if (!this.everyHour) {
        instants = [instants[0]];
      }
      const found = (dir === 1 ? instants : instants.toReversed()).find(
        isBeyond,
      );
      if (found !== undefined) {
        return repeated !== undefined && (found - repeated) * dir > 0
          ? repeated
          : found;
      }
    }
  }

  /**
   * When `from` is inside a repeated period, the closest instant of the OTHER
   * pass: the second one going forward, the first one going back. The wall
   * times there are behind the one `from` shows, where `find` never looks.
   */
  protected findInOtherPass(dir: 1 | -1, from: number): number | undefined {
    // Going forward, only what follows real time runs in the second pass.
    if (dir === 1 && !this.everyHour) {
      return undefined;
    }
    const [first, second] = this.instantsOf(this.wallOf(from));
    if (second === undefined || (dir === 1 ? from >= second : from < second)) {
      return undefined;
    }
    const change = this.offsetChange(
      dir === 1 ? from : first,
      dir === 1 ? second : from,
    );
    const wall = this.findWall(
      dir,
      dir === 1
        ? this.wallOf(change) - CronExpression.SECOND
        : this.wallOf(change - 1) + 1,
    );
    return this.instantsOf(wall).find((instant) =>
      dir === 1 ? instant >= change : instant < change,
    );
  }

  /**
   * The closest wall time the expression names, strictly beyond `wall`.
   */
  protected findWall(dir: 1 | -1, wall: number): number {
    const { DAY, SECOND, MAX_DAYS } = CronExpression;
    let day = Math.floor(wall / DAY) * DAY;
    // Seconds since midnight, and one outside of the day for a whole new day.
    let time = (wall - day) / SECOND;
    for (let i = 0; i <= MAX_DAYS; i++) {
      if (this.matchesDay(day)) {
        const found = this.findTime(dir, time);
        if (found !== undefined) {
          return day + found * SECOND;
        }
      }
      day += dir * DAY;
      time = dir === 1 ? -1 : DAY / SECOND;
    }
    throw new AlephaError(
      `No valid ${dir === 1 ? "next" : "previous"} date was found.`,
    );
  }

  /**
   * The closest time of day strictly beyond `time`, in seconds since midnight.
   */
  protected findTime(dir: 1 | -1, time: number): number | undefined {
    const [seconds, minutes, hours] =
      dir === 1 ? this.times : this.times.map((values) => values.toReversed());
    // Whether a period of `length` seconds holds a time beyond `time`.
    const reaches = (start: number, length: number) =>
      dir === 1 ? start + length - 1 > time : start < time;
    for (const hour of hours) {
      if (!reaches(hour * 3600, 3600)) continue;
      for (const minute of minutes) {
        const start = hour * 3600 + minute * 60;
        if (!reaches(start, 60)) continue;
        const second = seconds.find((it) => reaches(start + it, 1));
        if (second !== undefined) {
          return start + second;
        }
      }
    }
    return undefined;
  }

  protected matchesDay(wall: number): boolean {
    const date = new Date(wall);
    if (!this.months.has(date.getUTCMonth() + 1)) {
      return false;
    }
    const day = this.days.has(date.getUTCDate());
    const weekday = this.weekdays.has(date.getUTCDay());
    return this.eitherDay ? day || weekday : day && weekday;
  }

  protected get everyHour(): boolean {
    return this.times[2].length === 24;
  }

  // -------------------------------------------------------------------------------------------------------------------
  // Wall times and instants

  protected instantOf(date: Date): number {
    const instant = date.getTime();
    if (Number.isNaN(instant)) {
      throw new AlephaError("Invalid start date.");
    }
    return instant;
  }

  protected wallOf(instant: number): number {
    const date = new Date(instant);
    // Not `getTimezoneOffset`, which drops the seconds of the old offsets.
    return Date.UTC(
      date.getFullYear(),
      date.getMonth(),
      date.getDate(),
      date.getHours(),
      date.getMinutes(),
      date.getSeconds(),
      date.getMilliseconds(),
    );
  }

  /**
   * What to add to a wall time around `instant` to get its instant.
   */
  protected offsetAt(instant: number): number {
    return instant - this.wallOf(instant);
  }

  /**
   * The instants showing this wall time, in order: one, two when the clock went
   * back over it, none when it went forward over it.
   */
  protected instantsOf(wall: number): number[] {
    const { DAY } = CronExpression;
    // A day before and a day after are on both sides of a change nearby.
    const offsets = [wall - DAY, wall, wall + DAY].map((it) =>
      this.offsetAt(it),
    );
    return [...new Set(offsets.map((offset) => wall + offset))]
      .filter((instant) => this.wallOf(instant) === wall)
      .sort((a, b) => a - b);
  }

  /**
   * The instant the clock went forward over this wall time.
   */
  protected endOfSkippedPeriod(wall: number): number {
    const { DAY } = CronExpression;
    // Read with the offset from before the change, it lands after it.
    const after = wall + this.offsetAt(wall - DAY);
    return this.offsetChange(after - DAY, after);
  }

  /**
   * The first instant in (`from`, `to`] whose offset is not the one of `from`.
   */
  protected offsetChange(from: number, to: number): number {
    const offset = this.offsetAt(from);
    let low = from;
    let high = to;
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      if (this.offsetAt(middle) === offset) {
        low = middle;
      } else {
        high = middle;
      }
    }
    return high;
  }
}

/**
 * What one field of a cron expression accepts. `names` count from 1.
 */
export interface CronField {
  min: number;
  max: number;
  names?: string[];
}
