export interface BunTestCase {
  /**
   * As the file writes it: relative to the root.
   */
  file: string;
  name: string;
  line?: number;
  state: "passed" | "failed" | "skipped" | "todo";
  message?: string;
  stack?: string;
}

/**
 * Reads the JUnit file `bun test` writes with `--reporter-junit-suites=flat`,
 * where a test has its groups in its name.
 */
export class BunTestJunit {
  /**
   * The name Bun gives what fails outside of any test.
   */
  public static readonly UNHANDLED = "(unhandled error)";

  public parse(junit: string): BunTestCase[] {
    const attributes = String.raw`((?:\s+[\w:-]+="[^"]*")*)\s*`;
    const testcase = new RegExp(
      `<testcase${attributes}(?:/>|>([\\s\\S]*?)</testcase>)`,
      "g",
    );
    const failure = new RegExp(
      `<failure${attributes}(?:/>|>([\\s\\S]*?)</failure>)`,
    );
    const skipped = new RegExp(`<skipped${attributes}/?>`);
    return [...junit.matchAll(testcase)].map(([, head, body = ""]) => {
      const { name = "", file = "", line } = this.attributes(head);
      const failed = failure.exec(body);
      const skip = skipped.exec(body);
      return {
        file,
        name,
        line: line ? Number(line) : undefined,
        state: failed
          ? "failed"
          : !skip
            ? "passed"
            : this.attributes(skip[1]).message === "TODO"
              ? "todo"
              : "skipped",
        message: failed ? this.attributes(failed[1]).message : undefined,
        stack: failed ? this.unescape(failed[2] ?? "") : undefined,
      };
    });
  }

  protected attributes(text: string): Record<string, string | undefined> {
    return Object.fromEntries(
      [...text.matchAll(/([\w:-]+)="([^"]*)"/g)].map(([, key, value]) => [
        key,
        this.unescape(value),
      ]),
    );
  }

  protected unescape(text: string): string {
    const named: Record<string, string> = {
      lt: "<",
      gt: ">",
      quot: '"',
      apos: "'",
      amp: "&",
    };
    return text.replace(
      /&(?:#x([\da-f]+)|#(\d+)|(lt|gt|quot|apos|amp));/gi,
      (_, hex, decimal, name) =>
        name
          ? named[name.toLowerCase()]
          : String.fromCodePoint(
              hex ? Number.parseInt(hex, 16) : Number(decimal),
            ),
    );
  }
}
