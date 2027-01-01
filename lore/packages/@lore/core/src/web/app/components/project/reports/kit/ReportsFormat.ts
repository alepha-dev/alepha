import { $inject } from "alepha";
import { I18nProvider } from "alepha/react/i18n";

import type { ReportsFigure } from "../../../../../../api/schemas/reportsFigureSchema.ts";

/**
 * How the Reports kit writes a figure (#Q5972): short, and never more precise
 * than what was measured.
 *
 * Every method answers "-" for `undefined`: nothing measured is not a zero.
 */
export class ReportsFormat {
  protected readonly i18n = $inject(I18nProvider);

  /**
   * What a figure with nothing measured reads as.
   */
  readonly none = "-";

  count(value?: number): string {
    return value === undefined ? this.none : this.number(Math.round(value), 0);
  }

  /**
   * `<1 min`, `14 min`, `1.9 h`, `23 h`, `2 d`.
   */
  duration(minutes?: number): string {
    if (minutes === undefined) {
      return this.none;
    }
    if (minutes < 1) {
      return this.i18n.tr("reports.unit.underMinute");
    }
    if (minutes < 60) {
      return this.unit("min", Math.round(minutes), 0);
    }
    const [unit, value] =
      minutes < 1440
        ? (["h", minutes / 60] as const)
        : (["d", minutes / 1440] as const);
    return this.unit(unit, value, value < 10 ? 1 : 0);
  }

  /**
   * A run too short for {@link duration}: `48 s`, then minutes.
   */
  seconds(minutes?: number): string {
    return minutes !== undefined && minutes < 2
      ? this.unit("s", Math.round(minutes * 60), 0)
      : this.duration(minutes);
  }

  percent(value?: number, digits = 0): string {
    return value === undefined
      ? this.none
      : `${this.number(value, digits, digits)}%`;
  }

  /**
   * `820`, `34 k`, `1.2 M`.
   */
  tokens(value?: number): string {
    if (value === undefined) {
      return this.none;
    }
    if (value >= 1e6) {
      return this.unit("M", value / 1e6, 1);
    }
    return value >= 1000
      ? this.unit("k", value / 1000, 0)
      : this.number(value, 0);
  }

  /**
   * A size in decimal units, to three digits: `609 B`, `72.9 kB`, `2.66 MB`.
   */
  bytes(value?: number): string {
    if (value === undefined) {
      return this.none;
    }
    const size = Math.abs(value);
    const [unit, amount] =
      size < 1000
        ? (["B", value] as const)
        : size < 999_500
          ? (["kB", value / 1000] as const)
          : size < 999_500_000
            ? (["MB", value / 1e6] as const)
            : (["GB", value / 1e9] as const);
    return this.unit(
      unit,
      amount,
      unit === "B"
        ? 0
        : Math.abs(amount) < 10
          ? 2
          : Math.abs(amount) < 100
            ? 1
            : 0,
    );
  }

  /**
   * A bucket of the axis, by its first day: `14 Dec`, or `Dec 2026` by month.
   */
  date(date: string, grain: "day" | "week" | "month" = "day"): string {
    return this.i18n.l(date, {
      date: grain === "month" ? "MMM YYYY" : "D MMM",
    });
  }

  /**
   * How far `value` moved from `previous`, or nothing when there is no telling:
   * no comparison, nothing measured, or a previous period at zero. Ten times
   * or more reads as a multiple, since "+1,840%" does not read at all.
   */
  delta(value?: number, previous?: number): ReportsDelta | undefined {
    if (value === undefined || !previous) {
      return undefined;
    }
    const percent = Math.round(((value - previous) / previous) * 100);
    return {
      direction: Math.sign(percent),
      text:
        percent >= 900
          ? this.i18n.tr("reports.delta.times", {
              args: [this.number(value / previous, 0)],
            })
          : `${percent > 0 ? "+" : ""}${this.number(percent, 0)}%`,
    };
  }

  /**
   * How far `value` moved, in its own unit, for a figure a percentage would
   * round to nothing.
   */
  change(
    value: number | undefined,
    previous: number | undefined,
    write: (value: number) => string,
  ): ReportsDelta | undefined {
    if (value === undefined || previous === undefined) {
      return undefined;
    }
    const difference = value - previous;
    return {
      direction: Math.sign(difference),
      text: `${difference > 0 ? "+" : ""}${write(difference)}`,
    };
  }

  /**
   * How far a percentage moved, in points.
   */
  points(value?: number, previous?: number): ReportsDelta | undefined {
    if (value === undefined || previous === undefined) {
      return undefined;
    }
    const difference = Math.round((value - previous) * 10) / 10;
    return {
      direction: Math.sign(difference),
      text: `${difference > 0 ? "+" : ""}${this.i18n.tr("reports.unit.pt", {
        args: [this.number(difference, 1, 1)],
      })}`,
    };
  }

  /**
   * The line under a count: what the previous period held, or, with no
   * comparison, the pace.
   */
  countFooter(figure: ReportsFigure, days: number): string {
    if (figure.previous === undefined) {
      return this.i18n.tr("reports.footer.perDay", {
        args: [this.number((figure.value ?? 0) / days, 1)],
      });
    }
    const previous = this.count(figure.previous);
    return days === 1
      ? this.i18n.tr("reports.footer.before.one", { args: [previous] })
      : this.i18n.tr("reports.footer.before", {
          args: [previous, String(days)],
        });
  }

  /**
   * The line under a median duration: how long nearly all of them took.
   */
  withinFooter(p85?: number): string | undefined {
    return p85 === undefined
      ? undefined
      : this.i18n.tr("reports.footer.within", { args: [this.duration(p85)] });
  }

  protected unit(
    unit: "s" | "min" | "h" | "d" | "k" | "M" | "B" | "kB" | "MB" | "GB",
    value: number,
    digits: number,
  ): string {
    return this.i18n.tr(`reports.unit.${unit}`, {
      args: [this.number(value, digits)],
    });
  }

  protected number(value: number, digits: number, least = 0): string {
    return this.i18n.l(value, {
      number: { maximumFractionDigits: digits, minimumFractionDigits: least },
    });
  }
}

export interface ReportsDelta {
  /**
   * -1, 0 or 1.
   */
  direction: number;
  text: string;
}
