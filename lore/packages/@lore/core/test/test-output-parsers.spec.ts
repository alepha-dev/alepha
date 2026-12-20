import { TestOutputParsers, TraceStepCards } from "@lore/core/schemas";
import { describe, expect, it } from "vitest";

// Real output of this repository's runners (Vitest 5 in lore/, bun test in
// bay/), captured without a TTY as a job's Bash call sees it, paths made
// neutral.
const VITEST_FAILED =
  '\n RUN  v5.1.2 /work/acme/lore\n\n \u276f |@lore/chat| test/ping.spec.ts (3 tests | 1 failed | 1 skipped) 30ms\n   \u276f PingController (3)\n     \u276f GET /api/ping (3)\n       \u00d7 returns an ISO timestamp 20ms\n \u276f |@lore/chat| test/other.spec.ts (2 tests | 1 failed) 22ms\n   \u276f Other (2)\n     \u00d7 fails too 14ms\n\n\u23af\u23af\u23af\u23af\u23af\u23af\u23af Failed Tests 2 \u23af\u23af\u23af\u23af\u23af\u23af\u23af\n\n FAIL  |@lore/chat| test/other.spec.ts > Other > fails too\nAssertionError: expected \'pong\' to be \'ping\' // Object.is equality\n\nExpected: "ping"\nReceived: "pong"\n\n \u276f test/other.spec.ts:8:20\n      6|   });\n      7|   it("fails too", () => {\n      8|     expect("pong").toBe("ping");\n       |                    ^\n      9|   });\n     10| });\n\n\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af[1/2]\u23af\n\n FAIL  |@lore/chat| test/ping.spec.ts > PingController > GET /api/ping > returns an ISO timestamp\nAssertionError: expected { timestamp: 1734600000 } to deeply equal { Object (timestamp) }\n\n- Expected\n+ Received\n\n  {\n-   "timestamp": "2026-12-20T10:00:00.000Z",\n+   "timestamp": 1734600000,\n  }\n\n \u276f test/ping.spec.ts:9:41\n      7|     });\n      8|     it("returns an ISO timestamp", () => {\n      9|       expect({ timestamp: 1734600000 }).toEqual({ timestamp: "2026-12-\u2026\n       |                                         ^\n     10|     });\n     11|     it.skip("skips this", () => {});\n\n\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af[2/2]\u23af\n\n\n Test Files  2 failed | 1 passed (3)\n      Tests  2 failed | 3 passed | 1 skipped (6)\n   Start at  20:26:50\n   Duration  425ms (transform 37%, import 24%, tests 21%, worker 17%, environment 2%)\n\n';

const VITEST_PASSED =
  "\n RUN  v5.1.2 /work/acme/lore\n\n\n Test Files  1 passed (1)\n      Tests  1 passed (1)\n   Start at  20:26:59\n   Duration  211ms (import 41%, worker 26%, tests 16%, transform 16%, environment 1%)\n\n";

const BUN_FAILED =
  'bun test v1.4.5 (a7733435c)\n\nsrc/other.test.ts:\n3 | describe("Other", () => {\n4 |   it("works", () => {\n5 |     expect("a").toBe("a");\n6 |   });\n7 |   it("fails too", () => {\n8 |     expect("pong").toBe("ping");\n                       ^\nerror: expect(received).toBe(expected)\n\nExpected: "ping"\nReceived: "pong"\n\n      at <anonymous> (/work/acme/bay/src/other.test.ts:8:20)\n(fail) Other > fails too [2.66ms]\n\nsrc/ping.test.ts:\n4 |   describe("GET /api/ping", () => {\n5 |     it("answers 200", () => {\n6 |       expect(1).toBe(1);\n7 |     });\n8 |     it("returns an ISO timestamp", () => {\n9 |       expect({ timestamp: 1734600000 }).toEqual({ timestamp: "2026-12-20T10:00:00.000Z" } as never);\n                                            ^\nerror: expect(received).toEqual(expected)\n\n  {\n-   "timestamp": "2026-12-20T10:00:00.000Z",\n+   "timestamp": 1734600000,\n  }\n\n- Expected  - 1\n+ Received  + 1\n\n      at <anonymous> (/work/acme/bay/src/ping.test.ts:9:41)\n(fail) PingController > GET /api/ping > returns an ISO timestamp [10.21ms]\n\n 2 pass\n 1 skip\n 2 fail\n 4 expect() calls\nRan 5 tests across 2 files. [30.00ms]\n';

const BUN_PASSED =
  "bun test v1.4.5 (a7733435c)\n\n 1 pass\n 2 filtered out\n 0 fail\n 1 expect() calls\nRan 1 test across 1 file. [11.00ms]\n";

// `yarn v` over two workspaces: `yarn workspaces foreach` prefixes each line
// of Bay's `bun test`, then Lore's Vitest prints its own summary.
const YARN_V_MIXED =
  '[@alepha/bay]: bun test v1.4.5 (a7733435c)\n[@alepha/bay]: \n[@alepha/bay]: src/other.test.ts:\n[@alepha/bay]: 3 | describe("Other", () => {\n[@alepha/bay]: 4 |   it("works", () => {\n[@alepha/bay]: 5 |     expect("a").toBe("a");\n[@alepha/bay]: 6 |   });\n[@alepha/bay]: 7 |   it("fails too", () => {\n[@alepha/bay]: 8 |     expect("pong").toBe("ping");\n[@alepha/bay]:                        ^\n[@alepha/bay]: error: expect(received).toBe(expected)\n[@alepha/bay]: \n[@alepha/bay]: Expected: "ping"\n[@alepha/bay]: Received: "pong"\n[@alepha/bay]: \n[@alepha/bay]:       at <anonymous> (/work/acme/bay/src/other.test.ts:8:20)\n[@alepha/bay]: (fail) Other > fails too [2.66ms]\n[@alepha/bay]: \n[@alepha/bay]: src/ping.test.ts:\n[@alepha/bay]: 4 |   describe("GET /api/ping", () => {\n[@alepha/bay]: 5 |     it("answers 200", () => {\n[@alepha/bay]: 6 |       expect(1).toBe(1);\n[@alepha/bay]: 7 |     });\n[@alepha/bay]: 8 |     it("returns an ISO timestamp", () => {\n[@alepha/bay]: 9 |       expect({ timestamp: 1734600000 }).toEqual({ timestamp: "2026-12-20T10:00:00.000Z" } as never);\n[@alepha/bay]:                                             ^\n[@alepha/bay]: error: expect(received).toEqual(expected)\n[@alepha/bay]: \n[@alepha/bay]:   {\n[@alepha/bay]: -   "timestamp": "2026-12-20T10:00:00.000Z",\n[@alepha/bay]: +   "timestamp": 1734600000,\n[@alepha/bay]:   }\n[@alepha/bay]: \n[@alepha/bay]: - Expected  - 1\n[@alepha/bay]: + Received  + 1\n[@alepha/bay]: \n[@alepha/bay]:       at <anonymous> (/work/acme/bay/src/ping.test.ts:9:41)\n[@alepha/bay]: (fail) PingController > GET /api/ping > returns an ISO timestamp [10.21ms]\n[@alepha/bay]: \n[@alepha/bay]:  2 pass\n[@alepha/bay]:  1 skip\n[@alepha/bay]:  2 fail\n[@alepha/bay]:  4 expect() calls\n[@alepha/bay]: Ran 5 tests across 2 files. [30.00ms]\n[@alepha/bay]: \n\n RUN  v5.1.2 /work/acme/lore\n\n \u276f |@lore/chat| test/ping.spec.ts (3 tests | 1 failed | 1 skipped) 30ms\n   \u276f PingController (3)\n     \u276f GET /api/ping (3)\n       \u00d7 returns an ISO timestamp 20ms\n \u276f |@lore/chat| test/other.spec.ts (2 tests | 1 failed) 22ms\n   \u276f Other (2)\n     \u00d7 fails too 14ms\n\n\u23af\u23af\u23af\u23af\u23af\u23af\u23af Failed Tests 2 \u23af\u23af\u23af\u23af\u23af\u23af\u23af\n\n FAIL  |@lore/chat| test/other.spec.ts > Other > fails too\nAssertionError: expected \'pong\' to be \'ping\' // Object.is equality\n\nExpected: "ping"\nReceived: "pong"\n\n \u276f test/other.spec.ts:8:20\n      6|   });\n      7|   it("fails too", () => {\n      8|     expect("pong").toBe("ping");\n       |                    ^\n      9|   });\n     10| });\n\n\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af[1/2]\u23af\n\n FAIL  |@lore/chat| test/ping.spec.ts > PingController > GET /api/ping > returns an ISO timestamp\nAssertionError: expected { timestamp: 1734600000 } to deeply equal { Object (timestamp) }\n\n- Expected\n+ Received\n\n  {\n-   "timestamp": "2026-12-20T10:00:00.000Z",\n+   "timestamp": 1734600000,\n  }\n\n \u276f test/ping.spec.ts:9:41\n      7|     });\n      8|     it("returns an ISO timestamp", () => {\n      9|       expect({ timestamp: 1734600000 }).toEqual({ timestamp: "2026-12-\u2026\n       |                                         ^\n     10|     });\n     11|     it.skip("skips this", () => {});\n\n\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af\u23af[2/2]\u23af\n\n\n Test Files  2 failed | 1 passed (3)\n      Tests  2 failed | 3 passed | 1 skipped (6)\n   Start at  20:26:50\n   Duration  425ms (transform 37%, import 24%, tests 21%, worker 17%, environment 2%)\n\n';

describe("TestOutputParsers (#Q5768)", () => {
  it("reads Vitest's counts, files and failures with file:line and assertion", () => {
    const run = TestOutputParsers.parse(VITEST_FAILED);
    expect(run).toMatchObject({
      passed: 3,
      failed: 2,
      skipped: 1,
      files: 3,
      filesFailed: 2,
    });
    expect(run?.failures).toHaveLength(2);
    expect(run?.failures[0]).toMatchObject({
      name: "Other › fails too",
      file: "test/other.spec.ts",
      line: 8,
      project: "@lore/chat",
    });
    expect(run?.failures[0]?.message).toContain('Expected: "ping"');
    expect(run?.failures[0]?.message).toContain('Received: "pong"');
    expect(run?.failures[1]).toMatchObject({
      name: "PingController › GET /api/ping › returns an ISO timestamp",
      file: "test/ping.spec.ts",
      line: 9,
    });
    expect(run?.failures[1]?.message).toContain('+   "timestamp": 1734600000,');
  });

  it("reads an all-green Vitest run", () => {
    expect(TestOutputParsers.parse(VITEST_PASSED)).toEqual({
      passed: 1,
      failed: 0,
      skipped: 0,
      files: 1,
      filesFailed: 0,
      failures: [],
    });
  });

  it("reads bun test's counts, files and failures", () => {
    const run = TestOutputParsers.parse(BUN_FAILED);
    expect(run).toMatchObject({
      passed: 2,
      failed: 2,
      skipped: 1,
      files: 2,
      filesFailed: 2,
    });
    expect(run?.failures[0]).toMatchObject({
      name: "Other › fails too",
      file: "src/other.test.ts",
      line: 8,
    });
    expect(run?.failures[0]?.message).toMatch(
      /^error: expect\(received\)\.toBe\(expected\)/,
    );
    expect(run?.failures[0]?.message).toContain('Received: "pong"');
    expect(run?.failures[0]?.message).not.toContain(" at ");
    expect(run?.failures[1]).toMatchObject({
      name: "PingController › GET /api/ping › returns an ISO timestamp",
      file: "src/ping.test.ts",
      line: 9,
    });
  });

  it("reads an all-green bun test run", () => {
    expect(TestOutputParsers.parse(BUN_PASSED)).toEqual({
      passed: 1,
      failed: 0,
      skipped: 0,
      files: 1,
      filesFailed: 0,
      failures: [],
    });
  });

  it("sums every block of a mixed yarn v run", () => {
    const run = TestOutputParsers.parse(YARN_V_MIXED);
    expect(run).toMatchObject({
      passed: 5,
      failed: 4,
      skipped: 2,
      files: 5,
      filesFailed: 4,
    });
    expect(run?.failures).toHaveLength(4);
  });

  it("recognises no summary in other output", () => {
    expect(TestOutputParsers.parse("Checked 12 files\nDone.")).toBeUndefined();
    expect(TestOutputParsers.parse("")).toBeUndefined();
  });

  it("keeps at most five failures", () => {
    const many = Array.from(
      { length: 8 },
      (_, i) => `src/a${i}.test.ts:\nerror: boom ${i}\n(fail) t${i} [1.00ms]`,
    ).join("\n");
    const run = TestOutputParsers.parse(`${many}\n 0 pass\n 8 fail\n`);
    expect(run?.failed).toBe(8);
    expect(run?.failures).toHaveLength(5);
  });
});

describe("TraceStepCards tests variant (#Q5768)", () => {
  it("recognises test runner commands, and nothing else", () => {
    for (const command of [
      "bun test",
      "cd bay && bun test src/a.test.ts 2>&1 | tail -40",
      "yarn vitest run packages/@lore/chat/test/a.spec.ts",
      "npx vitest run",
      "vitest run",
      "yarn test",
      "cd lore && yarn v --fast",
      "yarn w lore vitest run test/a.spec.ts",
      "CI=1 yarn test",
    ]) {
      expect(TraceStepCards.isTestCommand(command), command).toBe(true);
    }
    for (const command of [
      "yarn lint",
      "yarn typecheck",
      "bun run build",
      "grep vitest package.json",
      "yarn verify",
      "echo yarn test",
    ]) {
      expect(TraceStepCards.isTestCommand(command), command).toBe(false);
    }
  });

  it("builds a tests card from a test command's full output", () => {
    const card = TraceStepCards.build({
      name: "Bash",
      input: { command: "cd bay && bun test" },
      result: `Exit code 1\n${BUN_FAILED}`,
      isError: true,
      cwd: "/work/acme",
    });
    expect(card).toMatchObject({
      type: "tests",
      command: "cd bay && bun test",
      exitCode: 1,
      passed: 2,
      failed: 2,
      skipped: 1,
      files: 2,
    });
    expect(card?.type === "tests" && card.failures[0]?.file).toBe(
      "bay/src/other.test.ts",
    );
  });

  it("stays a shell card when a test command's output does not parse", () => {
    const card = TraceStepCards.build({
      name: "Bash",
      input: { command: "yarn test" },
      result: "Exit code 127\nyarn: command not found",
      isError: true,
    });
    expect(card?.type).toBe("shell");
  });

  it("makes a path relative to the checkout", () => {
    expect(TraceStepCards.repoPath("/work/acme/lore/a.ts", "/work/acme")).toBe(
      "lore/a.ts",
    );
    expect(
      TraceStepCards.repoPath("/elsewhere/a.ts", "/work/acme"),
    ).toBeUndefined();
    expect(TraceStepCards.repoPath("src/a.ts", "/work/acme", "bay")).toBe(
      "bay/src/a.ts",
    );
    expect(
      TraceStepCards.repoPath("src/a.ts", "/work/acme", "/work/acme/bay"),
    ).toBe("bay/src/a.ts");
    expect(TraceStepCards.repoPath("src/a.ts", undefined)).toBe("src/a.ts");
  });
});
