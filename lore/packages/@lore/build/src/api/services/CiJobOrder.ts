import type { CiPipelineJob } from "../schemas/ciPipelineJobSchema.ts";

/**
 * The order a pipeline's jobs were written in (#Q6890).
 *
 * Postgres keeps `jobs` in a `jsonb` column, which sorts the keys of an object
 * by length, then by bytes, so the order is kept beside it, in `jobOrder`. A
 * run needs no list of its own: its jobs are inserted in that order, and
 * {@link BY_INSERTION} reads them back in it.
 *
 * A key that is a plain number (`10`) keeps no place: a JavaScript object lists
 * those first, by value.
 */
export class CiJobOrder {
  /**
   * The jobs of a run as they were inserted: they share their `createdAt`, and
   * their ids follow each other.
   */
  public static readonly BY_INSERTION = [
    { column: "createdAt" as const, direction: "asc" as const },
    { column: "id" as const, direction: "asc" as const },
  ];

  /**
   * The record with its keys in `order`. Those it does not name come last, in
   * the record's own order: every key of a row stored without one.
   */
  public static restore(
    jobs: Record<string, CiPipelineJob>,
    order: string[] = [],
  ): Record<string, CiPipelineJob> {
    const keys = new Set([
      ...order.filter((key) => Object.hasOwn(jobs, key)),
      ...Object.keys(jobs),
    ]);
    return Object.fromEntries([...keys].map((key) => [key, jobs[key]!]));
  }
}
