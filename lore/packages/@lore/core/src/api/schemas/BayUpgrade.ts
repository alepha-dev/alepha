/**
 * The ways a Bay says it can be upgraded, on its inventory's host block.
 * `handoff` (the root daemon under systemd) and `supervised` (`bay agent`
 * under systemd --user or launchd, #Q4640, #Q4641) take the `upgrade`
 * command.
 */
export const BAY_UPGRADE_MODES = [
  "handoff",
  "supervised",
  "restart",
  "manual",
] as const;

/**
 * The modes that take the `upgrade` command from Lore.
 */
export const BAY_UPGRADABLE_MODES: readonly string[] = [
  "handoff",
  "supervised",
];

export type BayUpgradeMode = (typeof BAY_UPGRADE_MODES)[number];

/**
 * What Lore can say about a host's Bay version, held against the version
 * Lore would install.
 */
export interface BayUpgradeStatus {
  /**
   * The host runs a release older than the target.
   */
  upgradeAvailable: boolean;
  /**
   * It is behind, and cannot take the command: a person runs `install.sh`
   * on the machine.
   */
  upgradeByHand: boolean;
}

/**
 * Bay versions, as Lore compares them (#E152).
 *
 * A version is a strict `x.y.z`, the form of the repository's release tags,
 * or a build of the `latest` channel, `x.y.z-latest.<n>` (#Q6578): the only
 * two Bay's `upgrade` accepts. A machine may RUN another pre-release too (`1.2.3-q5218`, a hand-built Bay): it is compared as semver does,
 * below its own `x.y.z`, so every release from that `x.y.z` on is an upgrade
 * to it (#Q5296). Anything else (`dev`, a build suffix, a `git describe`
 * string) cannot be compared, so it is neither behind nor ahead.
 *
 * Browser-loadable, so the host page and the API read a version the same
 * way.
 */
export class BayUpgrade {
  /**
   * What an upgrade may install. Bay checks it again with its own
   * (`MACHINE_UPGRADE_VERSION`), and neither may loosen without the other:
   * a version is echoed into a command somebody pastes into a root shell.
   */
  static readonly VERSION =
    /^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})(?:-latest\.([1-9][0-9]{0,5}))?$/;

  /**
   * A version a machine may run: a release, or any pre-release of one
   * (`1.2.3-q5218`, `1.3.0-rc.1`).
   */
  static readonly RUNNING =
    /^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

  static isVersion(value: string | undefined): value is string {
    return value !== undefined && BayUpgrade.VERSION.test(value);
  }

  /**
   * A release or a pre-release: what {@link compare} reads. A `git describe`
   * string (`1.2.3-12-g4ad66a8`) is not one: it names a build AFTER 1.2.3,
   * which semver would sort below it.
   */
  static isRunning(value: string | undefined | null): value is string {
    return (
      value !== undefined &&
      value !== null &&
      value.length <= 64 &&
      BayUpgrade.RUNNING.test(value) &&
      !/-\d+-g[0-9a-f]+(?:-dirty)?$/i.test(value)
    );
  }

  /**
   * Negative when `a` is older than `b`, zero when they are the same,
   * `undefined` when either is not a version or a pre-release, or when two
   * different pre-releases of one `x.y.z` meet (their order is a build's,
   * not a release's). A pre-release sorts below its own `x.y.z`, and two
   * `latest` builds of one `x.y.z` sort by their number.
   */
  static compare(
    a: string | undefined,
    b: string | undefined,
  ): number | undefined {
    const left = BayUpgrade.isRunning(a)
      ? BayUpgrade.RUNNING.exec(a)
      : undefined;
    const right = BayUpgrade.isRunning(b)
      ? BayUpgrade.RUNNING.exec(b)
      : undefined;
    if (!left || !right) return undefined;
    for (let index = 1; index <= 3; index += 1) {
      const diff = Number(left[index]) - Number(right[index]);
      if (diff !== 0) return diff;
    }
    const [l, r] = [left[4], right[4]];
    if (l === r) return 0;
    if (l === undefined) return 1;
    if (r === undefined) return -1;
    const [m, n] = [BayUpgrade.latestNumber(a), BayUpgrade.latestNumber(b)];
    return m !== undefined && n !== undefined ? m - n : undefined;
  }

  /**
   * The `<n>` of an `x.y.z-latest.<n>` build, `undefined` for anything else.
   */
  static latestNumber(version: string | undefined): number | undefined {
    const number = BayUpgrade.VERSION.exec(version ?? "")?.[4];
    return number === undefined ? undefined : Number(number);
  }

  /**
   * The Bay version a Lore built as `metaVersion` installs: the release it
   * was built from.
   *
   * A Lore deployed from `main` reports `git describe`, `0.38.0-12-g4ad66a8`:
   * twelve commits after 0.38.0. Under semver that whole string sorts BELOW
   * 0.38.0, so it is never compared as it stands; the release is its `x.y.z`
   * prefix. A Lore with no tag behind it (`latest`) has no release to offer,
   * and neither has a pre-release build, whose prefix names a release that
   * may not exist yet.
   */
  static targetOf(metaVersion: string | undefined): string | undefined {
    const match = /^v?(\d+\.\d+\.\d+)(?:-\d+-g[0-9a-f]+)?$/.exec(
      metaVersion ?? "",
    );
    return match && BayUpgrade.isVersion(match[1]) ? match[1] : undefined;
  }

  /**
   * The `latest` build of the commit `git describe` names (#Q6579):
   * `1.8.0-42-g4ad66a8` is `1.8.1-latest.42`, above 1.8.0 and below any
   * release after it. CI names what it publishes with this, and a Lore
   * deployed from the same commit reads the same version from its own.
   * `undefined` at a release's own commit, and for anything else.
   */
  static latestOf(describe: string | undefined): string | undefined {
    const match = /^v?(\d+)\.(\d+)\.(\d+)-(\d+)-g[0-9a-f]+$/.exec(
      describe ?? "",
    );
    if (!match) return undefined;
    const [, major, minor, patch, commits] = match;
    const version = `${major}.${minor}.${Number(patch) + 1}-latest.${commits}`;
    return BayUpgrade.isVersion(version) ? version : undefined;
  }

  /**
   * Whether a host is behind, and whether it can be upgraded from Lore.
   *
   * A Bay that reports no mode is older than the command itself; `restart`
   * has no handoff drop-in and `manual` runs outside systemd. All three are
   * upgraded by hand: there is no swap-and-restart fallback.
   */
  static status(input: {
    bayVersion?: string;
    upgradeMode?: string;
    target?: string;
  }): BayUpgradeStatus {
    const behind =
      (BayUpgrade.compare(input.bayVersion, input.target) ?? 0) < 0;
    return {
      upgradeAvailable: behind,
      upgradeByHand:
        behind && !BAY_UPGRADABLE_MODES.includes(input.upgradeMode ?? ""),
    };
  }
}
