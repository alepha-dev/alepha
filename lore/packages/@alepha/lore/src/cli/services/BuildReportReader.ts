import { arch, cpus } from "node:os";

import { $inject, AlephaError } from "alepha";
import type { VerifyReport } from "alepha/cli";
import { FileSystemProvider } from "alepha/system";

/**
 * Reads what `alepha verify --report` wrote, and refuses what is not a
 * measure.
 */
export class BuildReportReader {
  /**
   * `VerifyReporter.FILE`, written out: see {@link read}.
   */
  public static readonly FILE = "node_modules/.alepha/verify-report.json";

  protected readonly fs = $inject(FileSystemProvider);

  /**
   * @throws AlephaError without a report, or with one of a run that failed.
   */
  public async read(root: string): Promise<VerifyReport> {
    const path = this.fs.join(root, BuildReportReader.FILE);
    if (!(await this.fs.exists(path))) {
      throw new AlephaError(
        `No build report at ${BuildReportReader.FILE}: run \`alepha verify --report\` first, in this folder.`,
      );
    }
    let raw: unknown;
    try {
      raw = JSON.parse(await this.fs.readTextFile(path));
    } catch (error) {
      throw new AlephaError(
        `${BuildReportReader.FILE} is not valid JSON: run \`alepha verify --report\` again.`,
        { cause: error },
      );
    }
    // Imported here: an `alepha` older than this CLI exports no such schema,
    // and a static import would stop every command of the CLI with it.
    const { verifyReportSchema } = await import("alepha/cli");
    const report = verifyReportSchema?.safeParse(raw);
    if (!report?.success) {
      throw new AlephaError(
        `${BuildReportReader.FILE} is not a report this CLI reads: run \`alepha verify --report\` again, with the \`alepha\` and \`@alepha/lore\` of one release.`,
      );
    }
    if (!report.data.complete) {
      throw new AlephaError(
        `The verification ${BuildReportReader.FILE} describes did not pass: nothing is pushed. Run \`alepha verify --report\` again.`,
      );
    }
    return report.data;
  }

  /**
   * This machine, outside a Lore job: its processor and its cores. Two
   * runners of one CI may have different ones, and their durations do not
   * compare.
   */
  public machine(): string {
    const cores = cpus();
    const model = cores[0]?.model.replace(/\s+/g, " ").trim();
    return `${!model || model === "unknown" ? arch() : model}, ${cores.length} cores`;
  }
}
