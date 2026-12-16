import { seeDocs } from "./BayDocs.ts";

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
}

export interface DoctorReport {
  ok: boolean;
  checks: Array<{ name: string } & DoctorResult>;
}

export class BayDoctor {
  protected readonly checks: DoctorCheck[] = [];

  public register(check: DoctorCheck): void {
    if (this.checks.some((it) => it.name === check.name)) {
      throw new Error(`doctor check "${check.name}" is registered twice`);
    }
    this.checks.push(check);
  }

  /** The registered checks, in order. */
  public list(): ReadonlyArray<Readonly<DoctorCheck>> {
    return this.checks;
  }

  public async run(context: DoctorContext = {}): Promise<DoctorReport> {
    const results: DoctorReport["checks"] = [];
    for (const check of this.checks) {
      let result: DoctorResult;
      try {
        result = await check.run(context);
      } catch (error) {
        result = {
          status: "fail",
          detail: error instanceof Error ? error.message : String(error),
        };
      }
      results.push(
        result.status === "warn" || result.status === "fail"
          ? {
              name: check.name,
              ...result,
              detail: `${result.detail}; ${seeDocs(result.docs ?? check.docs)}`,
              docs: result.docs ?? check.docs,
            }
          : { name: check.name, ...result },
      );
    }
    return {
      ok: results.every((it) => it.status !== "fail"),
      checks: results,
    };
  }
}
