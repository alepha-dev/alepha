import { Alepha } from "alepha";
import { describe, it } from "vitest";

import {
  $logger,
  CliFormatterProvider,
  JsonFormatterProvider,
  LogDestinationProvider,
  LogFormatterProvider,
  MemoryDestinationProvider,
  PrettyFormatterProvider,
  RawFormatterProvider,
} from "../index.ts";

/**
 * A logger is the last thing that should fail on the error it is given: a
 * cause chain that loops on itself used to throw a `RangeError` out of
 * `log.error`, and the error was never written (#Q6400).
 */
describe("logging an error with causes", () => {
  class App {
    log = $logger();
  }

  const formatters = {
    json: JsonFormatterProvider,
    pretty: PrettyFormatterProvider,
    raw: RawFormatterProvider,
    cli: CliFormatterProvider,
  };

  const write = (
    formatter: (typeof formatters)[keyof typeof formatters],
    data: unknown,
  ): string => {
    const alepha = Alepha.create({
      env: { LOG_LEVEL: "error", NO_COLOR: "true" },
    })
      .with({ provide: LogFormatterProvider, use: formatter })
      .with({
        provide: LogDestinationProvider,
        use: MemoryDestinationProvider,
      });
    alepha.inject(App).log.error("boom", data as Error);
    const { logs } = alepha.inject(MemoryDestinationProvider);
    if (logs.length !== 1) throw new Error(`${logs.length} lines written`);
    return logs[0]!.formatted;
  };

  const count = (text: string, part: string) => text.split(part).length - 1;

  const loops = () => {
    const first = new Error("first-error");
    const second = new Error("second-error", { cause: first });
    first.cause = second;
    const self = new Error("self-error");
    self.cause = self;
    return { first, self };
  };

  for (const [name, formatter] of Object.entries(formatters)) {
    it(`ends a looping chain with [Circular] (${name})`, ({ expect }) => {
      const { first, self } = loops();

      const line = write(formatter, first);
      expect(line).toContain("first-error");
      expect(line).toContain("second-error");
      expect(count(line, "[Circular]")).toBe(1);
      expect(count(write(formatter, self), "[Circular]")).toBe(1);
    });

    it(`does not throw on one nested in the data (${name})`, ({ expect }) => {
      const { first } = loops();
      const line = write(formatter, { error: first, jobId: 7 });
      expect(line).toContain("boom");
      // The raw format writes no data but an error's.
      if (name !== "raw") {
        expect(line).toContain("second-error");
        expect(line).toContain("7");
        expect(count(line, "[Circular]")).toBe(1);
      }
    });

    it(`writes an ordinary chain whole (${name})`, ({ expect }) => {
      const root = new Error("root-error");
      const middle = new Error("middle-error", { cause: root });
      const line = write(formatter, new Error("top-error", { cause: middle }));
      const at = ["top-error", "middle-error", "root-error"].map((it) =>
        line.indexOf(it),
      );
      expect(at.every((it) => it >= 0)).toBe(true);
      expect(at).toEqual([...at].sort((a, b) => a - b));
      expect(line).not.toContain("[Circular]");
    });
  }

  it("keeps the JSON shape: causes nested, none on the last", ({ expect }) => {
    const root = new TypeError("root-error");
    const json = JSON.parse(
      write(JsonFormatterProvider, new Error("top-error", { cause: root })),
    );
    expect(json.error).toMatchObject({
      name: "Error",
      message: "top-error",
      cause: { name: "TypeError", message: "root-error" },
    });
    expect(json.error.cause).not.toHaveProperty("cause");
  });
});
