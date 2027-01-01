import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";
import { NotFoundError } from "alepha/server";

import { GitBackend } from "../backends/GitBackend.ts";
import {
  type CodeDependenciesRow,
  codeDependencies,
} from "../entities/codeDependencies.ts";
import type { CodeNpmPackageRow } from "../entities/codeNpmPackages.ts";
import type { CodeRepository } from "../entities/codeRepositories.ts";
import type { CodeDependencies } from "../schemas/codeDependenciesSchema.ts";
import type { CodeDependencyReleases } from "../schemas/codeDependencyReleasesSchema.ts";
import type { CodeDependencyResource } from "../schemas/codeDependencySchema.ts";
import type { CodeVendoredSource } from "../schemas/codeVendoredSourceSchema.ts";
import {
  type CodeDependency,
  CodeDependencyReader,
} from "./CodeDependencyReader.ts";
import { NpmPackageService } from "./NpmPackageService.ts";
import { NpmVersions } from "./NpmVersions.ts";
import { VendoredSourceService } from "./VendoredSourceService.ts";

/**
 * A repository's dependencies against npm (#E270): the check that writes the
 * snapshot, and what the Dependencies tab reads of it.
 *
 * Reading never starts a check by itself: {@link isBehind} says one is owed,
 * and `CodeDependencyJobs` is what runs it.
 */
export class CodeDependencyService {
  /**
   * How long a repository waits before npm can be asked again for it.
   */
  public static readonly REQUEST_EVERY_MINUTES = 5;
  /**
   * A package npm answered for this recently is not asked again, whichever
   * repository wants it.
   */
  public static readonly PACKAGE_FRESH_MINUTES = 10;
  public static readonly RELEASES_LISTED = 100;

  protected readonly dt = $inject(DateTimeProvider);
  protected readonly backend = $inject(GitBackend);
  protected readonly reader = $inject(CodeDependencyReader);
  protected readonly npm = $inject(NpmPackageService);
  protected readonly vendoredSources = $inject(VendoredSourceService);
  protected readonly snapshots = $repository(codeDependencies);

  /**
   * Reads the default branch, npm and the source it vendors, and writes the
   * snapshot. Answers whether another check is owed: the branch moved, or npm
   * was wanted again, while this one ran.
   */
  public async check(repository: CodeRepository): Promise<boolean> {
    const before = await this.find(repository.id);
    const request = before?.refreshRequestedAt;
    const wanted = this.isWaiting(before);
    const tip = await this.tipOf(repository);
    const reading = tip
      ? await this.reader.read(repository, tip)
      : { state: "no-manifest" as const, packages: [] };

    const olderThan =
      wanted && request
        ? this.dt
            .of(request)
            .subtract(CodeDependencyService.PACKAGE_FRESH_MINUTES, "minutes")
            .toISOString()
        : undefined;
    const known = await this.npm.refresh(
      reading.packages
        .filter((it) => it.registry === "npm")
        .map((it) => it.name),
      { olderThan },
    );
    // Whatever became of the lockfile: a vendored source needs none.
    const vendored =
      tip && reading.state !== "no-manifest"
        ? await this.vendoredSources.check(repository, tip, {
            olderThan,
            before: await this.vendoredOf(repository.id),
          })
        : undefined;
    const packages = reading.packages.map((it) =>
      this.compare(it, known.get(it.name)),
    );
    const count = (update: CodeDependencyResource["update"]) =>
      packages.filter((it) => it.update === update).length;

    const incoming = <K extends keyof CodeDependenciesRow>(key: K) =>
      this.snapshots.excluded(key);
    await this.snapshots.upsert(
      {
        repositoryId: repository.id,
        commitSha: tip,
        state: reading.state,
        manager: "manager" in reading ? reading.manager : undefined,
        lockfile: "lockfile" in reading ? reading.lockfile : undefined,
        packages,
        total: packages.length,
        major: count("major"),
        minor: count("minor"),
        patch: count("patch"),
        vendored,
        vendoredBehind: this.isVendoredBehind(vendored) ? 1 : 0,
        checkedAt: this.checkedAt(before, known),
        refreshServedAt: request,
      },
      {
        target: ["repositoryId"],
        // From the incoming row, so that what is gone is cleared.
        // `refreshRequestedAt` is left out: somebody may be asking right now.
        set: {
          commitSha: incoming("commitSha"),
          state: incoming("state"),
          manager: incoming("manager"),
          lockfile: incoming("lockfile"),
          packages: incoming("packages"),
          total: incoming("total"),
          major: incoming("major"),
          minor: incoming("minor"),
          patch: incoming("patch"),
          vendored: incoming("vendored"),
          vendoredBehind: incoming("vendoredBehind"),
          checkedAt: incoming("checkedAt"),
          refreshServedAt: incoming("refreshServedAt"),
        },
      },
    );

    const after = await this.find(repository.id);
    return this.isWaiting(after) || (await this.tipOf(repository)) !== tip;
  }

  /**
   * When npm last answered for the package it answered for the longest ago:
   * one that is down, or that stopped halfway, must not read as checked.
   */
  protected checkedAt(
    before: Head | undefined,
    known: Map<string, CodeNpmPackageRow>,
  ): string | undefined {
    const [oldest] = [...known.values()].map((it) => it.checkedAt).sort();
    return oldest ?? before?.checkedAt;
  }

  /**
   * Writes a repository no check can finish as one that cannot be read, so
   * that its page stops waiting and nothing starts a check again before the
   * next push, "Check now" or night.
   */
  public async giveUp(repository: CodeRepository): Promise<void> {
    const before = await this.find(repository.id);
    const failed = {
      commitSha: await this.tipOf(repository),
      state: "unreadable" as const,
      packages: [],
      total: 0,
      major: 0,
      minor: 0,
      patch: 0,
      refreshServedAt: before?.refreshRequestedAt,
    };
    await this.snapshots.upsert(
      { repositoryId: repository.id, ...failed },
      { target: ["repositoryId"], set: failed },
    );
  }

  protected compare(
    dependency: CodeDependency,
    row: CodeNpmPackageRow | undefined,
  ): CodeDependencyResource {
    const { registry, ...rest } = dependency;
    if (registry === "other") {
      return { ...rest, update: "unknown", unknown: "registry" };
    }
    if (!row) return { ...rest, update: "unknown", unknown: "unanswered" };
    if (row.status === "missing" || !row.latest) {
      return { ...rest, update: "unknown", unknown: "missing" };
    }
    const behindSince = NpmVersions.behindSince(
      rest.installed,
      row.latest,
      row.releases,
    );
    const update = NpmVersions.updateOf(rest.installed, row.latest);
    const inRange =
      update === "major"
        ? NpmVersions.inRange(rest.installed, row.latest, row.releases)
        : undefined;
    return {
      ...rest,
      update,
      latest: row.latest,
      ...(inRange ? { inRange } : {}),
      ...(behindSince ? { behindSince } : {}),
      ...(row.repository ? { repository: row.repository } : {}),
    };
  }

  /**
   * Asks for npm to be read again, unless it was within
   * {@link REQUEST_EVERY_MINUTES}.
   *
   * One conditional write decides, so two requests at once, on two replicas,
   * leave one.
   */
  public async request(repositoryId: number): Promise<boolean> {
    const now = this.dt.now();
    await this.ensure(repositoryId);
    const before = now
      .subtract(CodeDependencyService.REQUEST_EVERY_MINUTES, "minutes")
      .toISOString();
    const moved = await this.snapshots.updateMany(
      {
        repositoryId: { eq: repositoryId },
        or: [
          { refreshRequestedAt: { isNull: true } },
          { refreshRequestedAt: { lt: before } },
        ],
      },
      { refreshRequestedAt: now.toISOString() },
    );
    return moved.length > 0;
  }

  /**
   * The night's request, for every repository at once and never refused.
   */
  public async requestAll(repositoryIds: number[]): Promise<void> {
    const now = this.dt.nowISOString();
    await this.snapshots.upsertMany(
      repositoryIds.map((repositoryId) => ({
        repositoryId,
        state: "pending" as const,
        packages: [],
        refreshRequestedAt: now,
      })),
      {
        target: ["repositoryId"],
        set: {
          refreshRequestedAt: this.snapshots.excluded("refreshRequestedAt"),
        },
        returning: false,
      },
    );
  }

  /**
   * The tab's count, or undefined for a repository without a `package.json`
   * at its root. `owed`: a check should run.
   */
  public async summary(
    repository: CodeRepository,
    tip: string | undefined,
  ): Promise<
    { state: Head["state"]; behind: number; owed: boolean } | undefined
  > {
    if (!tip) return undefined;
    const row = await this.find(repository.id);
    // A commit no check has read yet may have added or dropped the file.
    const manifest =
      row?.commitSha === tip
        ? row.state !== "no-manifest"
        : await this.hasManifest(repository, tip);
    if (!manifest) return undefined;
    const known = row && row.state !== "no-manifest" ? row : undefined;
    return {
      state: known?.state ?? "pending",
      behind: known
        ? known.major + known.minor + known.patch + known.vendoredBehind
        : 0,
      owed: this.isBehind(row, tip),
    };
  }

  /**
   * The snapshot, and whether a check is owed.
   */
  public async read(
    repository: CodeRepository,
  ): Promise<{ resource: CodeDependencies; owed: boolean }> {
    const tip = await this.tipOf(repository);
    const row = await this.snapshots.findOne({
      where: { repositoryId: { eq: repository.id } },
    });
    const owed = tip !== undefined && this.isBehind(row, tip);
    return {
      owed,
      resource: {
        state: tip ? (row?.state ?? "pending") : "no-manifest",
        checking: owed,
        manager: row?.manager,
        lockfile: row?.lockfile,
        commitSha: row?.commitSha,
        checkedAt: row?.checkedAt,
        packages: row?.packages ?? [],
        vendored: row?.vendored,
      },
    };
  }

  /**
   * The releases one package of the snapshot is behind by. Only for a package
   * the repository has: the route is no way to read npm through Lore.
   */
  public async releases(
    repository: CodeRepository,
    name: string,
    installed: string,
  ): Promise<CodeDependencyReleases> {
    const row = await this.snapshots.findOne({
      where: { repositoryId: { eq: repository.id } },
    });
    const dependency = row?.packages.find(
      (it) => it.name === name && it.installed === installed,
    );
    if (!dependency) {
      throw new NotFoundError("This repository does not use that package.");
    }
    const npm =
      dependency.unknown === "registry"
        ? undefined
        : (await this.npm.find([name])).get(name);
    if (!npm || !dependency.latest) return { releases: [], total: 0 };
    const missed = NpmVersions.missed(
      installed,
      dependency.latest,
      npm.releases,
    );
    return {
      releases: missed.slice(0, CodeDependencyService.RELEASES_LISTED),
      total: missed.length,
      installedAt: npm.releases.find((it) => it.version === installed)?.at,
    };
  }

  /**
   * Whether the snapshot is not the one of `tip`, or npm is wanted again.
   */
  protected isBehind(row: Head | undefined, tip: string): boolean {
    return row?.commitSha !== tip || this.isWaiting(row);
  }

  protected isWaiting(row: Head | undefined): boolean {
    return (
      row?.refreshRequestedAt !== undefined &&
      row.refreshRequestedAt !== row.refreshServedAt
    );
  }

  /**
   * The row without its packages.
   */
  protected async find(repositoryId: number): Promise<Head | undefined> {
    const [row] = await this.snapshots.findMany({
      where: { repositoryId: { eq: repositoryId } },
      columns: [
        "commitSha",
        "state",
        "major",
        "minor",
        "patch",
        "vendoredBehind",
        "checkedAt",
        "refreshRequestedAt",
        "refreshServedAt",
      ],
      limit: 1,
    });
    return row;
  }

  /**
   * What the last check found of the vendored source.
   */
  protected async vendoredOf(
    repositoryId: number,
  ): Promise<CodeVendoredSource | undefined> {
    const [row] = await this.snapshots.findMany({
      where: { repositoryId: { eq: repositoryId } },
      columns: ["vendored"],
      limit: 1,
    });
    return row?.vendored;
  }

  protected isVendoredBehind(
    vendored: CodeVendoredSource | undefined,
  ): boolean {
    return vendored?.update === "range" || vendored?.update === "latest";
  }

  protected async ensure(repositoryId: number): Promise<void> {
    if (await this.find(repositoryId)) return;
    await this.snapshots.upsert(
      { repositoryId, state: "pending", packages: [] },
      // A check that wrote the row in between keeps it.
      { target: ["repositoryId"], set: { repositoryId } },
    );
  }

  protected async tipOf(
    repository: CodeRepository,
  ): Promise<string | undefined> {
    return await this.backend.resolve(
      repository.backendRef,
      `refs/heads/${repository.defaultBranch}`,
    );
  }

  protected async hasManifest(
    repository: CodeRepository,
    tip: string,
  ): Promise<boolean> {
    const entries = await this.backend.tree(repository.backendRef, tip, "");
    return (
      entries?.some((it) => it.type === "blob" && it.name === "package.json") ??
      false
    );
  }
}

/**
 * What every question but the tab's list is answered from.
 */
type Head = Pick<
  CodeDependenciesRow,
  | "commitSha"
  | "state"
  | "major"
  | "minor"
  | "patch"
  | "vendoredBehind"
  | "checkedAt"
  | "refreshRequestedAt"
  | "refreshServedAt"
>;
