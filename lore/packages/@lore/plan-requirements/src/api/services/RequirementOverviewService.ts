import { collectKeysetPages } from "@lore/core/api";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { type Requirement, requirements } from "../entities/requirements.ts";
import {
  REQUIREMENT_PRIORITIES,
  REQUIREMENT_STATUSES,
  REQUIREMENT_TYPES,
  worstRequirementStatus,
} from "../requirementOrder.ts";
import { readinessOf, requirementsOfRelease } from "../requirementReadiness.ts";
import { requirementUseCaseState } from "../requirementUseCaseState.ts";
import type {
  RequirementFilter,
  RequirementGrouping,
} from "../schemas/requirementFilterSchema.ts";
import type {
  RequirementOverview,
  RequirementStatusCounts,
} from "../schemas/requirementOverviewSchema.ts";
import type { RequirementRowGroup } from "../schemas/requirementRowGroupSchema.ts";
import type { RequirementRow } from "../schemas/requirementRowSchema.ts";
import type { RequirementRowsQuery } from "../schemas/requirementRowsQuerySchema.ts";
import {
  RequirementService,
  type RequirementTrace,
  type RequirementTraces,
} from "./RequirementService.ts";

/**
 * What the Requirements page reads (#E264): the groups with their counts and
 * their matrix cells first, then the rows of the groups the reader opens. A
 * status is derived, never stored, so both read through
 * `RequirementService.traceOf` and count in memory; what leaves the server is
 * the counts, or one group's rows.
 */
export class RequirementOverviewService {
  protected readonly requirements = $repository(requirements);
  protected readonly requirementService = $inject(RequirementService);

  /**
   * Every group the filters keep, with its counts, and the page's counters.
   */
  public async overview(
    projectId: number,
    filter: RequirementFilter,
  ): Promise<RequirementOverview> {
    const { traces } = await this.requirementService.traceOf(
      await this.rowsOf(projectId),
    );
    const kept = traces.filter((it) => this.matches(it, filter));
    const groups = new Map<string, RequirementTrace[]>();
    for (const it of kept) {
      const key = this.groupOf(it, filter.groupBy);
      const list = groups.get(key);
      if (list) list.push(it);
      else groups.set(key, [it]);
    }
    const keys = [...groups.keys()].sort((a, b) =>
      this.compareGroups(filter.groupBy, a, b),
    );
    const byNumber = (a: { number: number }, b: { number: number }) =>
      a.number - b.number;
    return {
      total: traces.length,
      statuses: this.countsOf(traces),
      matching: kept.length,
      groups: keys.map((key) => {
        const mine = groups.get(key)!;
        const criteria = mine.flatMap((it) => it.criteria);
        return {
          key,
          count: mine.length,
          statuses: this.countsOf(mine),
          criteria: criteria.length,
          passed: criteria.filter((it) => it.result === "passed").length,
          epics: this.cellsOf(mine, (it) => it.coveringEpics),
          personas: this.cellsOf(mine, (it) => it.personas),
        };
      }),
      epics: [
        ...new Map(
          kept
            .flatMap((it) => it.coveringEpics)
            .map((it) => [it.number, { number: it.number, title: it.title }]),
        ).values(),
      ].sort(byNumber),
      personas: [
        ...new Map(
          kept.flatMap((it) => it.personas).map((it) => [it.number, it]),
        ).values(),
      ].sort(byNumber),
      sourceChanged: traces
        .filter((it) => it.row.sourceChanged)
        .map((it) => ({ number: it.row.number, statement: it.row.statement })),
      readiness: filter.releaseId
        ? readinessOf(
            requirementsOfRelease(traces, filter.releaseId).map((it) => ({
              number: it.row.number,
              statement: it.row.statement,
              priority: it.row.priority,
              status: it.status,
            })),
          )
        : undefined,
    };
  }

  /**
   * The first rows of each group asked for, with how many it has. Only the
   * requirements of those groups are read when the grouping is a column.
   */
  public async rows(
    projectId: number,
    query: RequirementRowsQuery,
  ): Promise<RequirementRowGroup[]> {
    const read = await this.requirementService.traceOf(
      await this.rowsOf(
        projectId,
        query.groupBy,
        query.groups.map((it) => it.key),
      ),
    );
    const kept = this.sorted(
      read.traces.filter((it) => this.matches(it, query)),
      query.sort,
    );
    return query.groups.map((group) => {
      const mine = kept.filter(
        (it) =>
          this.groupOf(it, query.groupBy) === group.key &&
          this.inCell(it.coveringEpics, group.epic) &&
          this.inCell(it.personas, group.persona),
      );
      return {
        key: group.key,
        total: mine.length,
        rows: mine
          .slice(0, group.size)
          .map((it) => this.toRow(it, group.key, read.useCases)),
      };
    });
  }

  protected async rowsOf(
    projectId: number,
    groupBy?: RequirementGrouping,
    keys: string[] = [],
  ): Promise<Requirement[]> {
    const narrowed = keys.includes("") ? undefined : groupBy;
    const rows = await collectKeysetPages((limit, afterId) =>
      this.requirements.findMany({
        where: {
          projectId: { eq: projectId },
          ...(narrowed === "chapter"
            ? { chapter: { inArray: keys } }
            : narrowed === "priority"
              ? { priority: { inArray: keys as Requirement["priority"][] } }
              : narrowed === "type"
                ? { type: { inArray: keys as Requirement["type"][] } }
                : {}),
          ...(afterId === undefined ? {} : { id: { gt: afterId } }),
        },
        orderBy: [{ column: "id", direction: "asc" }],
        limit,
      }),
    );
    rows.sort((a, b) => a.number - b.number);
    // Asked for the requirements with no chapter too, which no list of values
    // matches: narrowed here, before anything is derived from a row.
    return groupBy === "chapter"
      ? rows.filter((it) => keys.includes(it.chapter ?? ""))
      : rows;
  }

  protected toRow(
    trace: RequirementTrace,
    group: string,
    useCases: RequirementTraces["useCases"],
  ): RequirementRow {
    const { row, criteria } = trace;
    const ids = [...new Set(criteria.map((it) => it.useCaseId))];
    return {
      id: row.id,
      number: row.number,
      statement: row.statement,
      paragraph: row.paragraph,
      type: row.type,
      priority: row.priority,
      status: trace.status,
      sourceChanged: row.sourceChanged,
      targetRelease: trace.targetRelease,
      metric: row.metric,
      metricValue: row.metricValue,
      group,
      useCases: ids
        .flatMap((id) => {
          const useCase = useCases.get(id);
          if (!useCase) return [];
          return [
            {
              number: useCase.number,
              state: requirementUseCaseState(
                criteria
                  .filter((it) => it.useCaseId === id)
                  .map((it) => it.result),
                useCase,
              ),
            },
          ];
        })
        .sort((a, b) => a.number - b.number),
      criteria: criteria.length,
      passed: criteria.filter((it) => it.result === "passed").length,
    };
  }

  protected countsOf(traces: RequirementTrace[]): RequirementStatusCounts {
    const counts: RequirementStatusCounts = {
      verified: 0,
      failing: 0,
      in_development: 0,
      covered: 0,
      not_covered: 0,
      no_data: 0,
    };
    for (const it of traces) counts[it.status] += 1;
    return counts;
  }

  /**
   * A group's requirements per epic or per persona, the ones with none under
   * 0. A requirement of two epics counts in both.
   */
  protected cellsOf(
    traces: RequirementTrace[],
    of: (trace: RequirementTrace) => Array<{ number: number }>,
  ): RequirementOverview["groups"][number]["epics"] {
    const cells = new Map<number, RequirementTrace[]>();
    for (const it of traces) {
      const numbers = of(it).map((target) => target.number);
      for (const number of numbers.length ? numbers : [0]) {
        const list = cells.get(number);
        if (list) list.push(it);
        else cells.set(number, [it]);
      }
    }
    return [...cells]
      .sort(([a], [b]) => a - b)
      .map(([number, mine]) => ({
        number,
        count: mine.length,
        status: worstRequirementStatus(this.countsOf(mine)),
      }));
  }

  protected inCell(
    targets: Array<{ number: number }>,
    number: number | undefined,
  ): boolean {
    if (number === undefined) return true;
    return number === 0
      ? targets.length === 0
      : targets.some((it) => it.number === number);
  }

  protected matches(
    trace: RequirementTrace,
    filter: RequirementFilter,
  ): boolean {
    const { row } = trace;
    const search = filter.search?.trim().toLowerCase();
    if (
      search &&
      !`#S${row.number} ${row.statement} ${row.chapter ?? ""}`
        .toLowerCase()
        .includes(search)
    ) {
      return false;
    }
    if (filter.status?.length && !filter.status.includes(trace.status)) {
      return false;
    }
    if (filter.type?.length && !filter.type.includes(row.type)) return false;
    if (filter.priority?.length && !filter.priority.includes(row.priority)) {
      return false;
    }
    if (filter.verifiedBy) {
      const verified =
        filter.verifiedBy === "usecases"
          ? trace.criteria.length > 0
          : filter.verifiedBy === "metric"
            ? !!row.metric
            : trace.criteria.length === 0 && !row.metric;
      if (!verified) return false;
    }
    return (
      filter.releaseId === undefined ||
      trace.targetRelease?.id === filter.releaseId
    );
  }

  protected groupOf(
    trace: RequirementTrace,
    groupBy: RequirementGrouping,
  ): string {
    if (groupBy === "none") return "";
    if (groupBy === "chapter") return trace.row.chapter ?? "";
    if (groupBy === "status") return trace.status;
    return groupBy === "priority" ? trace.row.priority : trace.row.type;
  }

  /**
   * Chapters as written ("2. Field", "10. Integrations"), numbers compared as
   * numbers and no chapter last; the other groupings in their enum's order.
   */
  protected compareGroups(
    groupBy: RequirementGrouping,
    a: string,
    b: string,
  ): number {
    if (groupBy === "chapter" || groupBy === "none") {
      if (!a || !b) return a ? -1 : b ? 1 : 0;
      return a.localeCompare(b, "en", { numeric: true });
    }
    const order: readonly string[] =
      groupBy === "priority"
        ? REQUIREMENT_PRIORITIES
        : groupBy === "status"
          ? REQUIREMENT_STATUSES
          : REQUIREMENT_TYPES;
    return order.indexOf(a) - order.indexOf(b);
  }

  /**
   * By number unless the reader sorted by a column, whose ties stay by
   * number. A requirement with no release comes last either way.
   */
  protected sorted(
    traces: RequirementTrace[],
    sort = "requirement",
  ): RequirementTrace[] {
    const descending = sort.startsWith("-");
    const field = descending ? sort.slice(1) : sort;
    const direction = descending ? -1 : 1;
    const release = (it: RequirementTrace) =>
      it.targetRelease?.tag ?? it.targetRelease?.title;
    const compare = (a: RequirementTrace, b: RequirementTrace): number => {
      switch (field) {
        case "type":
          return (
            REQUIREMENT_TYPES.indexOf(a.row.type) -
            REQUIREMENT_TYPES.indexOf(b.row.type)
          );
        case "priority":
          return (
            REQUIREMENT_PRIORITIES.indexOf(a.row.priority) -
            REQUIREMENT_PRIORITIES.indexOf(b.row.priority)
          );
        case "status":
          return (
            REQUIREMENT_STATUSES.indexOf(a.status) -
            REQUIREMENT_STATUSES.indexOf(b.status)
          );
        case "release":
          return (release(a) ?? "").localeCompare(release(b) ?? "", "en", {
            numeric: true,
          });
        default:
          return a.row.number - b.row.number;
      }
    };
    return [...traces].sort((a, b) => {
      if (field === "release" && !release(a) !== !release(b)) {
        return release(a) ? -1 : 1;
      }
      return direction * compare(a, b) || a.row.number - b.row.number;
    });
  }
}
