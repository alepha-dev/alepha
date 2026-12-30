import { $inject } from "alepha";
import { type DateTime, DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import {
  type CodeNpmPackageRow,
  codeNpmPackages,
} from "../entities/codeNpmPackages.ts";
import { CodeDependencyReader } from "./CodeDependencyReader.ts";
import { NpmRegistry } from "./NpmRegistry.ts";

/**
 * The npm packages every project's repositories use (#E270), kept in one
 * table so npm is asked once per package, not once per repository.
 */
export class NpmPackageService {
  /**
   * Documents read at the same time.
   */
  public static readonly CONCURRENCY = 3;
  /**
   * Rows written per statement: releases make a row heavy.
   */
  public static readonly BATCH = 200;
  public static readonly UNUSED_DAYS = 30;
  /**
   * Failures in a row after which npm counts as down.
   */
  public static readonly FAILURES = 10;
  /**
   * How long nobody asks npm once it is down, or asked to slow down.
   */
  public static readonly PAUSE_MINUTES = 10;
  /**
   * How long one refresh may ask for: the next ones wait for it.
   */
  public static readonly ASK_MINUTES = 10;

  protected readonly log = $logger();
  protected readonly dt = $inject(DateTimeProvider);
  protected readonly registry = $inject(NpmRegistry);
  protected readonly packages = $repository(codeNpmPackages);
  protected turn: Promise<void> = Promise.resolve();
  /**
   * Until when npm is left alone. In memory: another replica finds out by
   * itself.
   */
  protected pausedUntil?: DateTime;

  /**
   * The rows of `names`, npm asked first for each one it has no row for, or
   * one last asked before `olderThan`. A name npm did not answer for keeps
   * its row, or has none, and so do all of them while npm is left alone.
   *
   * ⚠️ `names` leaves for npm: the caller has left out the ones of another
   * registry.
   */
  public async refresh(
    names: string[],
    options: { olderThan?: string } = {},
  ): Promise<Map<string, CodeNpmPackageRow>> {
    const wanted = [...new Set(names)].filter((name) =>
      CodeDependencyReader.isPackageName(name),
    );
    const known = await this.find(wanted);
    if (this.dueOf(wanted, known, options.olderThan).length > 0) {
      await this.inTurn(async () => {
        // Read again: the refresh before this one may have asked already.
        const rows = await this.find(wanted);
        const due = this.dueOf(wanted, rows, options.olderThan);
        if (due.length > 0) await this.ask(due, rows);
      });
    }
    await this.touch(wanted, known);
    return await this.find(wanted);
  }

  protected dueOf(
    names: string[],
    known: Map<string, CodeNpmPackageRow>,
    olderThan: string | undefined,
  ): string[] {
    return names.filter((name) => {
      const row = known.get(name);
      return (
        !row ||
        (olderThan !== undefined &&
          this.dt.of(row.checkedAt).isBefore(this.dt.of(olderThan)))
      );
    });
  }

  /**
   * One refresh asks npm at a time: at night every repository is checked at
   * once, and most of them share their packages.
   */
  protected async inTurn(run: () => Promise<void>): Promise<void> {
    const turn = this.turn.then(run);
    this.turn = turn.catch(() => {});
    await turn;
  }

  public async find(names: string[]): Promise<Map<string, CodeNpmPackageRow>> {
    if (names.length === 0) return new Map();
    const rows = await this.packages.findMany({
      where: { name: { inArray: names } },
      limit: names.length,
    });
    return new Map(rows.map((row) => [row.name, row]));
  }

  /**
   * Deletes the rows no check needed for {@link UNUSED_DAYS} days.
   */
  public async deleteUnused(): Promise<number> {
    const before = this.dt
      .now()
      .subtract(NpmPackageService.UNUSED_DAYS, "days")
      .toISOString();
    return (await this.packages.deleteMany({ usedAt: { lt: before } })).length;
  }

  protected async ask(
    due: string[],
    known: Map<string, CodeNpmPackageRow>,
  ): Promise<void> {
    if (this.pausedUntil && this.dt.now().isBefore(this.pausedUntil)) return;
    const until = this.dt.now().add(NpmPackageService.ASK_MINUTES, "minutes");
    const queue = [...due];
    const unchanged: string[] = [];
    let answered: Array<Omit<CodeNpmPackageRow, "id">> = [];
    let failed = 0;
    let inARow = 0;
    let stopped: "limited" | "down" | "slow" | undefined;
    const flush = async () => {
      const rows = answered;
      answered = [];
      // From the incoming row, so that what a package lost is cleared.
      const incoming = <K extends keyof CodeNpmPackageRow>(key: K) =>
        this.packages.excluded(key);
      await this.packages.upsertMany(rows, {
        target: ["name"],
        set: {
          status: incoming("status"),
          latest: incoming("latest"),
          repository: incoming("repository"),
          releases: incoming("releases"),
          etag: incoming("etag"),
          checkedAt: incoming("checkedAt"),
          usedAt: incoming("usedAt"),
        },
        returning: false,
      });
    };
    const worker = async () => {
      while (!stopped) {
        if (!this.dt.now().isBefore(until)) {
          stopped = "slow";
          return;
        }
        const name = queue.shift();
        if (name === undefined) return;
        const answer = await this.registry.read(name, known.get(name)?.etag);
        const now = this.dt.nowISOString();
        const refused = answer.kind === "failed" || answer.kind === "limited";
        inARow = refused ? inARow + 1 : 0;
        if (answer.kind === "unchanged") {
          unchanged.push(name);
        } else if (answer.kind === "ok" || answer.kind === "missing") {
          const found = answer.kind === "ok" ? answer : undefined;
          answered.push({
            name,
            status: answer.kind,
            latest: found?.latest,
            repository: found?.repository,
            releases: found?.releases ?? [],
            etag: found?.etag,
            checkedAt: now,
            usedAt: now,
          });
          if (answered.length >= NpmPackageService.BATCH) await flush();
        } else {
          failed += 1;
          if (answer.kind === "limited") stopped = "limited";
          else if (inARow >= NpmPackageService.FAILURES) stopped ??= "down";
          this.log.debug("npm did not answer for a package", {
            reason: answer.reason,
          });
        }
      }
    };
    await Promise.all(
      Array.from({ length: NpmPackageService.CONCURRENCY }, () => worker()),
    );
    await flush();
    await this.stamp(unchanged, { checkedAt: this.dt.nowISOString() });
    if (stopped === "limited" || stopped === "down") {
      this.pausedUntil = this.dt
        .now()
        .add(NpmPackageService.PAUSE_MINUTES, "minutes");
    }
    if (failed > 0 || stopped) {
      this.log.warn("npm did not answer for some packages", {
        asked: due.length,
        failed,
        left: queue.length,
        stopped,
      });
    }
  }

  /**
   * Once a day is enough to tell a package in use from one that is not.
   */
  protected async touch(
    names: string[],
    known: Map<string, CodeNpmPackageRow>,
  ): Promise<void> {
    const yesterday = this.dt.now().subtract(1, "day");
    const stale = names.filter((name) => {
      const row = known.get(name);
      return row && this.dt.of(row.usedAt).isBefore(yesterday);
    });
    await this.stamp(stale, { usedAt: this.dt.nowISOString() });
  }

  /**
   * In batches: an update hands back every row it wrote, releases included.
   */
  protected async stamp(
    names: string[],
    dates: { checkedAt: string } | { usedAt: string },
  ): Promise<void> {
    for (let at = 0; at < names.length; at += NpmPackageService.BATCH) {
      await this.packages.updateMany(
        { name: { inArray: names.slice(at, at + NpmPackageService.BATCH) } },
        dates,
      );
    }
  }
}
