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
}

export interface DoctorCheck {
  /** Short, stable name: `bun`, `config`, `docker`, `lore.link`. */
  name: string;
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

  public async run(context: DoctorContext = {}): Promise<DoctorReport> {
    const results: DoctorReport["checks"] = [];
    for (const check of this.checks) {
      try {
        results.push({ name: check.name, ...(await check.run(context)) });
      } catch (error) {
        results.push({
          name: check.name,
          status: "fail",
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return {
      ok: results.every((it) => it.status !== "fail"),
      checks: results,
    };
  }
}
