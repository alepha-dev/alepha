/**
 * What a command prints for a human or a script, on stdout.
 *
 * The logger is for what happens; this is for what a command answers. A
 * `--json` answer is one JSON document and nothing else, so a script can
 * pipe it.
 */
export class BayOutput {
  public line(text = ""): void {
    process.stdout.write(`${text}\n`);
  }

  /** Said beside the answer, on stderr: a `--json` answer stays one document. */
  public error(text: string): void {
    process.stderr.write(`${text}\n`);
  }

  public json(value: unknown): void {
    process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  }
}
