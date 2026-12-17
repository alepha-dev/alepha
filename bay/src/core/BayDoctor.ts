import { AlephaError } from "alepha";

import { BayDocs } from "./BayDocs.ts";
import type { BayPathSet } from "./BayPaths.ts";

/**
 * `bay doctor`'s checks.
 *
 * Every module registers what it can verify on this machine; `bay doctor`
 * runs them all in registration order and fails when one fails. A check
 * that does not apply here (a Linux-only module on macOS, a module that is
 * off) answers `skip`, never `ok`: a skip that reads as a pass hides the
 * module nobody tested.
 */
export type DoctorStatus = "ok" | "warn" | "fail" | "skip";

export interface DoctorResult {
  status: DoctorStatus;
  detail: string;
  /** The guide section that explains a warning or a failure. */
  docs?: string;
}

export interface DoctorCheck {
  /** Short, stable name: `bun`, `config`, `docker`, `lore.link`. */
  name: string;
  /**
   * The module the check is about, as Lore shows it (#Q5280): `core`,
   * `metrics`, `runners`, `apps`, `ingress`, `upgrade`. Defaults to the
   * name's prefix before its dot, else `core`.
   */
  module?: string;
  /**
   * The check reaches past this machine (a registry, a backup target):
   * the inventory keeps its last result longer rather than probe again.
   */
  network?: boolean;
  /**
   * The guide section that explains what the check looks at, as `bay docs`
   * takes it (`lore-connector#agents`): a warning or a failure ends with
   * `see: bay docs <it>` (#Q5268), so the reader on the machine knows where
   * to read next. A spec resolves every one against the shipped pages.
   */
  docs: string;
  run: (context: DoctorContext) => Promise<DoctorResult> | DoctorResult;
}

export interface DoctorContext {
  user?: boolean;
  /** The daemon's own paths, when it runs the checks itself (#Q5280). */
  paths?: BayPathSet;
}

export interface DoctorReport {
  ok: boolean;
  checks: Array<{ name: string } & DoctorResult>;
}

export class BayDoctor {
  /** The marks `bay doctor` prints its lines with. */
  public static readonly MARK = {
    ok: "ok  ",
    warn: "warn",
    fail: "FAIL",
    skip: "skip",
  } as const;

  /** One check's line, word for word as `bay doctor` prints it. */
  public static line(check: { name: string } & DoctorResult): string {
    return `${BayDoctor.MARK[check.status]}  ${check.name}: ${check.detail}`;
  }

  /** The module a check is about: its own, else its name's prefix, else core. */
  public static module(check: DoctorCheck): string {
    return (
      check.module ??
      (check.name.includes(".") ? check.name.split(".")[0]! : "core")
    );
  }

  protected readonly checks: DoctorCheck[] = [];

  public register(check: DoctorCheck): void {
    if (this.checks.some((it) => it.name === check.name)) {
      throw new AlephaError(`doctor check "${check.name}" is registered twice`);
    }
    this.checks.push(check);
  }

  /** The checks, in registration order. */
  public list(): readonly DoctorCheck[] {
    return this.checks;
  }

  /**
   * One check, a throw read as its failure. A warning or a failure ends with
   * the guide section to read (#Q5268).
   */
  public async runOne(
    check: DoctorCheck,
    context: DoctorContext = {},
  ): Promise<DoctorResult> {
    let result: DoctorResult;
    try {
      result = await check.run(context);
    } catch (error) {
      result = {
        status: "fail",
        detail: error instanceof Error ? error.message : String(error),
      };
    }
    if (result.status !== "warn" && result.status !== "fail") return result;
    const docs = result.docs ?? check.docs;
    return {
      ...result,
      detail: `${result.detail}; ${BayDocs.seeDocs(docs)}`,
      docs,
    };
  }

  public async run(context: DoctorContext = {}): Promise<DoctorReport> {
    const results: DoctorReport["checks"] = [];
    for (const check of this.checks) {
      results.push({
        name: check.name,
        ...(await this.runOne(check, context)),
      });
    }
    return {
      ok: results.every((it) => it.status !== "fail"),
      checks: results,
    };
  }
}
