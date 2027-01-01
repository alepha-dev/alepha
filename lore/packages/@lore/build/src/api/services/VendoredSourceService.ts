import { $inject } from "alepha";
import { $logger } from "alepha/logger";

import type { CodeRepository } from "../entities/codeRepositories.ts";
import type { CodeVendoredSource } from "../schemas/codeVendoredSourceSchema.ts";
import {
  VendorLockReader,
  type VendorLockReading,
  type VendorLockSource,
} from "./VendorLockReader.ts";
import {
  type VendorClone,
  VendorRemote,
  type VendorRemoteRelease,
} from "./VendorRemote.ts";

/**
 * How far the source a repository vendors is behind what it follows (#E277).
 *
 * The rules are those of `alepha vendor sync`
 * (`framework/packages/alepha/src/cli/vendor`): what this says is behind is
 * what the next sync would move.
 */
export class VendoredSourceService {
  /**
   * What it missed, listed at most.
   */
  public static readonly MISSED_LISTED = 100;

  /**
   * Nothing known, and nothing missed.
   */
  protected readonly nothing: Comparison = {
    update: "unknown",
    commits: 0,
    missed: [],
    missedTotal: 0,
  };

  protected readonly log = $logger();
  protected readonly lock = $inject(VendorLockReader);
  protected readonly remote = $inject(VendorRemote);

  /**
   * The vendored source at `commit`, or undefined when there is none. Never
   * throws: npm's half of the check goes on without it.
   *
   * `before` is kept when the remote does not answer this time, as long as
   * the file still says the same.
   */
  public async check(
    repository: CodeRepository,
    commit: string,
    options: { olderThan?: string; before?: CodeVendoredSource } = {},
  ): Promise<CodeVendoredSource | undefined> {
    let reading: VendorLockReading | undefined;
    try {
      reading = await this.lock.read(repository, commit);
      if (!reading) return undefined;
      const { source, packages } = reading;
      if (!source) return this.unknown(reading, "source");
      const found = await this.remote.use(
        source.remote,
        {
          olderThan: options.olderThan,
          needs: {
            commit: source.commit,
            ...(source.tag === "latest" ? { branch: source.branch } : {}),
          },
        },
        async (clone) => ({
          ...(await this.compare(clone, source)),
          checkedAt: clone.fetchedAt,
        }),
      );
      if (found && found.update !== "unknown") {
        return { ...this.named(source), packages, ...found };
      }
      return (
        this.kept(reading, options.before) ??
        this.unknown(reading, found ? "missing" : "unanswered")
      );
    } catch (error) {
      this.log.warn("A vendored source could not be checked", {
        repository: repository.id,
        error: error instanceof Error ? error.message : String(error),
      });
      if (!reading) return options.before;
      return (
        this.kept(reading, options.before) ??
        this.unknown(reading, "unanswered")
      );
    }
  }

  public async deleteUnused(): Promise<void> {
    try {
      await this.remote.deleteUnused();
    } catch (error) {
      this.log.warn("The unused vendored sources could not be deleted", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  protected async compare(
    clone: VendorClone,
    source: VendorLockSource,
  ): Promise<Comparison> {
    if (!(await this.remote.hasCommit(clone, source.commit)))
      return this.nothing;
    const releases = await this.remote.releases(clone);
    const current = this.point(source.commit, releases, source.tag);

    if (source.tag === "latest") {
      const tip = await this.remote.branch(clone, source.branch);
      if (!tip) return this.nothing;
      const { total, since, commits } = await this.remote.between(
        clone,
        source.commit,
        tip,
        VendoredSourceService.MISSED_LISTED,
      );
      return {
        current,
        target: this.point(tip, releases),
        update: total > 0 ? "range" : "same",
        commits: total,
        behindSince: since,
        missed: commits,
        missedTotal: total,
      };
    }

    const [newest] = releases;
    if (!newest) return this.nothing;
    const target = { commit: newest.commit, version: newest.version };
    if (!(await this.isNewer(clone, source, newest, releases))) {
      return { ...this.nothing, current, target, update: "same" };
    }
    const missed = await this.missedReleases(clone, source, current, releases);
    const { total } = await this.remote.between(
      clone,
      source.commit,
      newest.commit,
      1,
    );
    return {
      current,
      target,
      update: source.tag === "release" ? "range" : "latest",
      commits: total,
      behindSince: missed.map((it) => it.at).sort()[0],
      missed: missed.slice(0, VendoredSourceService.MISSED_LISTED),
      missedTotal: missed.length,
    };
  }

  /**
   * Whether the newest release is ahead of the current commit. Following
   * `release` never goes backwards: it has to contain the commit, unless the
   * commit is itself a lower release.
   */
  protected async isNewer(
    clone: VendorClone,
    source: VendorLockSource,
    newest: VendorRemoteRelease,
    releases: VendorRemoteRelease[],
  ): Promise<boolean> {
    if (newest.commit === source.commit) return false;
    if (source.tag !== "release") {
      return VendorRemote.compareVersions(newest.version, source.tag) > 0;
    }
    return (
      releases.some((it) => it.commit === source.commit) ||
      (await this.remote.contains(clone, newest.commit, source.commit))
    );
  }

  /**
   * The releases above the one the project is at, or above the last one its
   * commit contains.
   */
  protected async missedReleases(
    clone: VendorClone,
    source: VendorLockSource,
    current: Point,
    releases: VendorRemoteRelease[],
  ): Promise<VendorRemoteRelease[]> {
    const from =
      current.version ??
      (await this.remote.releases(clone, { in: source.commit }))[0]?.version;
    return from
      ? releases.filter(
          (it) => VendorRemote.compareVersions(it.version, from) > 0,
        )
      : releases;
  }

  /**
   * A commit, and the release it is. `preferred` when it is several.
   */
  protected point(
    commit: string,
    releases: VendorRemoteRelease[],
    preferred?: string,
  ): Point {
    const here = releases.filter((it) => it.commit === commit);
    const version = (here.find((it) => it.version === preferred) ?? here[0])
      ?.version;
    return { commit, ...(version ? { version } : {}) };
  }

  protected named(source: VendorLockSource) {
    const { remote, tag, branch } = source;
    return { remote, tag, branch };
  }

  /**
   * What was known, while the file names the same source, commit and tag.
   */
  protected kept(
    reading: VendorLockReading,
    before: CodeVendoredSource | undefined,
  ): CodeVendoredSource | undefined {
    const { source, packages } = reading;
    return before &&
      source &&
      before.update !== "unknown" &&
      before.remote === source.remote &&
      before.current?.commit === source.commit &&
      before.tag === source.tag &&
      before.branch === source.branch
      ? { ...before, packages }
      : undefined;
  }

  protected unknown(
    reading: VendorLockReading,
    reason: NonNullable<CodeVendoredSource["unknown"]>,
  ): CodeVendoredSource {
    const { source, packages } = reading;
    return {
      ...(source
        ? { ...this.named(source), current: { commit: source.commit } }
        : {}),
      packages,
      ...this.nothing,
      unknown: reason,
    };
  }
}

type Point = NonNullable<CodeVendoredSource["current"]>;

type Comparison = Omit<
  CodeVendoredSource,
  "remote" | "tag" | "branch" | "packages" | "checkedAt"
>;
