/**
 * Compares two versions of an npm package (#E270): how far apart they are,
 * and since when the older one is behind.
 */
export class NpmVersions {
  /**
   * Negative when `a` is older than `b`, by semver's precedence.
   */
  public static compare(a: string, b: string): number {
    const left = NpmVersions.parse(a);
    const right = NpmVersions.parse(b);
    for (let i = 0; i < 3; i++) {
      const diff = left.numbers[i]! - right.numbers[i]!;
      if (diff !== 0) return diff;
    }
    if (left.pre.length === 0 || right.pre.length === 0) {
      // A release comes after its own prereleases.
      return right.pre.length - left.pre.length;
    }
    for (let i = 0; i < Math.max(left.pre.length, right.pre.length); i++) {
      const x = left.pre[i];
      const y = right.pre[i];
      if (x === undefined) return -1;
      if (y === undefined) return 1;
      if (x === y) continue;
      const numeric = [x, y].map((it) => /^\d+$/.test(it));
      if (numeric[0] && numeric[1]) return Number(x) - Number(y);
      if (numeric[0] !== numeric[1]) return numeric[0] ? -1 : 1;
      return x < y ? -1 : 1;
    }
    return 0;
  }

  public static isStable(version: string): boolean {
    return NpmVersions.parse(version).pre.length === 0;
  }

  /**
   * How far `latest` is from `installed`. Under `0.x` a minor may break, so
   * it counts as a major. A prerelease is never an update.
   */
  public static updateOf(installed: string, latest: string): NpmUpdate {
    if (
      !NpmVersions.isStable(latest) ||
      NpmVersions.compare(installed, latest) >= 0
    ) {
      return "same";
    }
    const from = NpmVersions.parse(installed).numbers;
    const to = NpmVersions.parse(latest).numbers;
    if (from[0] !== to[0]) return "major";
    if (from[1] !== to[1]) return from[0] === 0 ? "major" : "minor";
    return "patch";
  }

  /**
   * The releases between `installed` and `latest`, `latest` included, newest
   * version first.
   */
  public static missed(
    installed: string,
    latest: string,
    releases: NpmRelease[],
  ): NpmRelease[] {
    if (NpmVersions.updateOf(installed, latest) === "same") return [];
    return releases
      .filter(
        ({ version }) =>
          NpmVersions.isStable(version) &&
          NpmVersions.compare(version, installed) > 0 &&
          NpmVersions.compare(version, latest) <= 0,
      )
      .sort((a, b) => NpmVersions.compare(b.version, a.version));
  }

  /**
   * When the first release newer than `installed` came out. By date, not by
   * version: a fix backported to an older line comes out later than the major
   * it follows.
   */
  public static behindSince(
    installed: string,
    latest: string,
    releases: NpmRelease[],
  ): string | undefined {
    return NpmVersions.missed(installed, latest, releases)
      .map((it) => it.at)
      .sort()[0];
  }

  protected static parse(version: string): {
    numbers: number[];
    pre: string[];
  } {
    const [core = ""] = version.split("+");
    const dash = core.indexOf("-");
    const numbers = (dash < 0 ? core : core.slice(0, dash)).split(".");
    return {
      numbers: [0, 1, 2].map((i) => Number(numbers[i]) || 0),
      pre: dash < 0 ? [] : core.slice(dash + 1).split("."),
    };
  }
}

export type NpmUpdate = "major" | "minor" | "patch" | "same";

export interface NpmRelease {
  version: string;
  /**
   * ISO date and time.
   */
  at: string;
}
