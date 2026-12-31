/**
 * `toolchain: "bun"` on an app that installs the packed `alepha`, with the real
 * Bun the CLI pins and installs (#Q6724).
 *
 * This repository stays on `node`, so nothing else runs `bun test`. The unit
 * specs check the command the CLI builds; these check what Bun does with it.
 *
 * Requires `yarn build` first, like the CLI suite: the tarball carries `dist/`.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const isWindows = process.platform === "win32";
// Outside the repository, whose own Vitest a lookup that climbs would find.
const WORK_DIR = join(
  realpathSync((isWindows && process.env.RUNNER_TEMP) || tmpdir()),
  `alepha-e2e-cli-bun-${createHash("sha256").update(ROOT).digest("hex").slice(0, 8)}`,
);
const PROJECT_DIR = join(WORK_DIR, "proj");
const CLI = join(
  PROJECT_DIR,
  "node_modules",
  ".bin",
  isWindows ? "alepha.cmd" : "alepha",
);

const run = (
  command: string,
  cwd: string,
  env: Record<string, string> = {},
  timeoutMs = 300_000,
): Promise<{ exitCode: number; output: string }> =>
  new Promise((resolvePromise, reject) => {
    const proc = spawn(command, [], {
      cwd,
      shell: true,
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        NODE_ENV: "development",
        NO_COLOR: "1",
        FORCE_COLOR: "0",
        CLAUDECODE: "",
        // Empty at first, whatever this machine already has in `~/.cache`.
        ALEPHA_TOOLS_DIR: join(WORK_DIR, "tools"),
        ...env,
      },
    });
    let output = "";
    proc.stdout.on("data", (data) => (output += data.toString()));
    proc.stderr.on("data", (data) => (output += data.toString()));
    proc.on("error", reject);
    proc.on("close", (code) => resolvePromise({ exitCode: code ?? 1, output }));
  });

const setUp = async (command: string, cwd: string) => {
  const { exitCode, output } = await run(command, cwd);
  if (exitCode !== 0) {
    throw new Error(`${command} failed:\n${output}`);
  }
};

const write = async (path: string, content: string) => {
  await mkdir(dirname(join(PROJECT_DIR, path)), { recursive: true });
  await writeFile(join(PROJECT_DIR, path), content);
};

const test = (args = "", env: Record<string, string> = {}) =>
  run(`"${CLI}" test ${args}`, PROJECT_DIR, {
    ALEPHA_TOOLCHAIN: "bun",
    ...env,
  });

describe('toolchain "bun" E2E', () => {
  beforeAll(async () => {
    if (!existsSync(join(ROOT, "packages/alepha/dist/bin/index.js"))) {
      throw new Error(
        "packages/alepha/dist is missing: run `yarn build` before `yarn e2e-cli`.",
      );
    }
    await rm(WORK_DIR, { recursive: true, force: true });
    await mkdir(PROJECT_DIR, { recursive: true });

    const tarball = join(WORK_DIR, "alepha.tgz");
    await setUp(`yarn workspace alepha pack -o "${tarball}"`, ROOT);

    await write(
      "package.json",
      JSON.stringify({ name: "e2e-bun", private: true, type: "module" }),
    );
    await setUp(
      `npm install --no-audit --no-fund "${tarball}" jsdom@31`,
      PROJECT_DIR,
    );
  }, 900_000);

  afterAll(async () => {
    if (isWindows && process.env.CI) {
      return;
    }
    await rm(WORK_DIR, { recursive: true, force: true });
  });

  beforeEach(async () => {
    for (const path of [
      "src",
      "test",
      "coverage",
      "alepha.config.ts",
      "bunfig.toml",
    ]) {
      await rm(join(PROJECT_DIR, path), { recursive: true, force: true });
    }
  });

  describe("the test options", () => {
    /**
     * What the second test of a file finds of the first one's mocks, and what
     * the options put around it.
     */
    const PROBE = `import { writeFileSync } from "node:fs";
import { expect, it, vi } from "vitest";

const mock = vi.fn(() => "original");
const target = { read: () => "original" };

it("leaves mocks and stubs behind", () => {
  mock.mockReturnValue("mocked");
  mock();
  vi.spyOn(target, "read").mockReturnValue("mocked");
  vi.stubEnv("PROBE_STUB", "stubbed");
  vi.stubGlobal("probeStub", "stubbed");
});

it("writes what is left", () => {
  writeFileSync("probe.json", JSON.stringify({
    calls: mock.mock.calls.length,
    mock: mock(),
    spy: target.read(),
    env: process.env.PROBE_STUB ?? null,
    global: globalThis.probeStub ?? null,
    hooks: typeof globalThis.afterEach,
    setup: globalThis.probeSetup ?? null,
    variable: process.env.PROBE_VARIABLE ?? null,
    dom: typeof document !== "undefined",
  }));
});

it("takes 300 ms", async () => {
  await new Promise((done) => setTimeout(done, 300));
});
`;
    const DEFAULTS = {
      calls: 0,
      mock: "mocked",
      spy: "mocked",
      env: "stubbed",
      global: "stubbed",
      hooks: "function",
      setup: null,
      variable: null,
      dom: false,
    };

    const probe = async (options: Record<string, unknown>) => {
      await rm(join(PROJECT_DIR, "probe.json"), { force: true });
      await write("src/probe.spec.ts", PROBE);
      await write("test/setup.ts", 'globalThis.probeSetup = "ran";\n');
      await write(
        "alepha.config.ts",
        `import { defineConfig } from "alepha/cli/config";\nexport default defineConfig({ test: ${JSON.stringify(options)} });\n`,
      );
      const { exitCode, output } = await test();
      const found = JSON.parse(
        await readFile(join(PROJECT_DIR, "probe.json"), "utf8"),
      );
      return { exitCode, output, found };
    };

    it.each<[Record<string, unknown>, Record<string, unknown>]>([
      [{}, {}],
      [{ globals: false }, { hooks: "undefined" }],
      [{ clearMocks: false }, { calls: 1 }],
      [{ mockReset: true }, { mock: "original", spy: "original" }],
      [{ restoreMocks: true }, { spy: "original" }],
      [{ unstubEnvs: true }, { env: null }],
      [{ unstubGlobals: true }, { global: null }],
      [{ setupFiles: "./test/setup.ts" }, { setup: "ran" }],
      [{ env: { PROBE_VARIABLE: "set" } }, { variable: "set" }],
      [{ environment: "jsdom" }, { dom: true }],
    ])("applies %j", async (options, expected) => {
      const { exitCode, output, found } = await probe(options);

      expect(exitCode, output).toBe(0);
      expect(found).toEqual({ ...DEFAULTS, ...expected });
    });

    it("applies testTimeout", async () => {
      const { exitCode, output } = await probe({ testTimeout: 50 });

      expect(exitCode).not.toBe(0);
      expect(output).toContain("(fail) takes 300 ms");
    });

    it("applies include and exclude", async () => {
      const passing = 'import { it } from "vitest";\nit("runs", () => {});\n';
      await write("src/one.check.ts", passing);
      await write("src/two.check.ts", 'throw new Error("excluded");\n');
      await write("src/three.spec.ts", 'throw new Error("not included");\n');
      await write(
        "alepha.config.ts",
        `import { defineConfig } from "alepha/cli/config";
export default defineConfig({
  test: { include: ["src/**/*.check.ts"], exclude: ["**/two.*"] },
});
`,
      );
      const { exitCode, output } = await test();

      expect(exitCode, output).toBe(0);
    });

    it("does not let the app's bunfig.toml change a run, and says so", async () => {
      await write("bunfig.toml", '[test]\npreload = ["./missing.ts"]\n');
      const { exitCode, output } = await probe({});

      expect(exitCode, output).toBe(0);
      expect(output).toContain("[test] of bunfig.toml");
    });
  });

  it("runs the projects of the React testing guide on both toolchains", async () => {
    const guide = await readFile(
      join(ROOT, "docs/1-guides/11-testing/2-react-tests.md"),
      "utf8",
    );
    const config =
      /```typescript check\n([\s\S]*?jsdomProject[\s\S]*?)```/.exec(guide)![1];
    await write("alepha.config.ts", config);
    await write(
      "src/server.spec.ts",
      `import { expect, it } from "vitest";
it("has no DOM", () => { expect(typeof document).toBe("undefined"); });
`,
    );
    await write(
      "src/page.browser.spec.ts",
      `import { Alepha } from "alepha";
import { expect, it } from "vitest";
it("has a DOM", () => {
  localStorage.setItem("a", "1");
  expect(localStorage.getItem("a")).toBe("1");
  expect(window.matchMedia("(max-width: 1px)").matches).toBe(false);
  expect(Alepha.create().isBrowser()).toBe(true);
});
`,
    );

    for (const toolchain of ["node", "bun"]) {
      const { exitCode, output } = await test("", {
        ALEPHA_TOOLCHAIN: toolchain,
      });
      expect(exitCode, output).toBe(0);
      const failing = await test("has.no.such.file", {
        ALEPHA_TOOLCHAIN: toolchain,
      });
      expect(failing.exitCode).not.toBe(0);
    }
  });

  it("writes the reports of --coverage on both toolchains", async () => {
    await write(
      "alepha.config.ts",
      'import { defineConfig } from "alepha/cli/config";\nexport default defineConfig({ test: { setupFiles: "./test/setup.ts" } });\n',
    );
    await write("test/setup.ts", "export const setup = () => 1;\n");
    await write(
      "src/calc.ts",
      `export const add = (a: number, b: number) => {
  return a + b;
};
export const sub = (a: number, b: number) => {
  return a - b;
};
export const never = () => {
  return 0;
};
`,
    );
    await write(
      "src/calc.spec.ts",
      `import { describe, expect, it } from "vitest";
import { add } from "./calc.ts";
describe("calc", () => {
  it("adds", () => { expect(add(1, 2)).toBe(3); });
  it.skip("skips", () => {});
  it.todo("todo");
});
describe.skip("skipped", () => { it("skips too", () => {}); });
`,
    );
    // Without a DOM, which the bare Vitest config of the app does not set.
    await write(
      "src/calc.browser.spec.ts",
      `import { expect, it } from "vitest";
import { sub } from "./calc.ts";
it("subtracts", () => { expect(sub(3, 2)).toBe(1); });
`,
    );
    const reports = async () => {
      const read = async (name: string) =>
        JSON.parse(await readFile(join(PROJECT_DIR, "coverage", name), "utf8"));
      return {
        summary: await read("coverage-summary.json"),
        results: await read("test-results.json"),
      };
    };
    const calc = join(PROJECT_DIR, "src/calc.ts");
    const counts = {
      numTotalTests: 5,
      numPassedTests: 2,
      numFailedTests: 0,
      numPendingTests: 2,
      numTodoTests: 1,
    };

    for (const toolchain of ["node", "bun"]) {
      const env = { ALEPHA_TOOLCHAIN: toolchain };
      const { exitCode, output } = await test("--coverage", env);
      expect(exitCode, output).toBe(0);

      const { summary, results } = await reports();
      expect(results).toMatchObject(counts);
      const ends = results.testResults.map((it: any) => it.endTime);
      expect(Math.max(...ends)).toBeGreaterThan(results.startTime);
      expect(Object.keys(summary)).toEqual(["total", calc]);
      if (toolchain === "bun") {
        // A line for each pass is one file covered by both.
        expect(summary.total.lines).toMatchObject({ covered: 5, total: 6 });
        expect(Object.keys(summary.total)).toEqual(["lines", "functions"]);
      }
    }

    await write(
      "src/fails.spec.ts",
      'import { expect, it } from "vitest";\nit("fails", () => { expect(1).toBe(2); });\n',
    );
    for (const toolchain of ["node", "bun"]) {
      await write("coverage/coverage-summary.json", "{}");
      const failing = await test("--coverage", { ALEPHA_TOOLCHAIN: toolchain });
      expect(failing.exitCode).not.toBe(0);
      expect(
        existsSync(join(PROJECT_DIR, "coverage/coverage-summary.json")),
      ).toBe(false);
      expect(
        JSON.parse(
          await readFile(
            join(PROJECT_DIR, "coverage/test-results.json"),
            "utf8",
          ),
        ),
      ).toMatchObject({ ...counts, numTotalTests: 6, numFailedTests: 1 });
    }
  });

  it("reports the run while it goes on, in an agent session too", async () => {
    await write(
      "alepha.config.ts",
      'import { defineConfig } from "alepha/cli/config";\nexport default defineConfig({});\n',
    );
    await write(
      "src/server.spec.ts",
      `import { describe, expect, it } from "vitest";
describe("cart", () => {
  it("adds", () => { expect(process.env.ALEPHA_PROGRESS_FILE).toBe(undefined); });
  it("removes", () => {
    expect(1).toBe(2);
  });
  it.skip("ships", () => {});
  it.fails("is known to fail", () => { throw new Error("known"); });
});
`,
    );
    await write("src/broken.spec.ts", '\nthrow new Error("does not load");\n');
    await write(
      "src/page.browser.spec.ts",
      `import { it } from "vitest";
it("is quick", () => {});
it("takes its time", async () => { await new Promise((r) => setTimeout(r, 2500)); });
`,
    );
    const file = join(WORK_DIR, "progress.ndjson");
    await rm(file, { force: true });
    const { exitCode, output } = await test("", {
      ALEPHA_PROGRESS_FILE: file,
      ALEPHA_PROGRESS_PARENT: "parent:1",
      CLAUDECODE: "1",
    });
    expect(exitCode, output).not.toBe(0);

    const lines = (await readFile(file, "utf8"))
      .trim()
      .split("\n")
      .map((it) => JSON.parse(it));
    expect(new Set(lines.map((it) => it.run)).size).toBe(1);
    expect(lines.every((it) => it.v === 1 && it.parent === "parent:1")).toBe(
      true,
    );

    const counts = lines.filter((it) => it.kind === "tests");
    expect(counts[0]).toMatchObject({ state: "running", files: 3, passed: 0 });
    // Written while the last test was still running.
    expect(counts).toContainEqual(
      expect.objectContaining({ state: "running", filesDone: 2, passed: 3 }),
    );
    expect(counts.at(-1)).toMatchObject({
      state: "failed",
      files: 3,
      filesDone: 3,
      filesFailed: 2,
      passed: 4,
      failed: 1,
      skipped: 1,
    });

    const failures = lines.filter((it) => it.kind === "failure");
    expect(failures).toHaveLength(2);
    expect(failures).toContainEqual(
      expect.objectContaining({
        name: "cart > removes",
        project: "server",
        file: "src/server.spec.ts",
        line: 5,
        message: expect.stringContaining("Expected: 2"),
      }),
    );
    expect(failures).toContainEqual(
      expect.objectContaining({
        name: "",
        file: "src/broken.spec.ts",
        line: 2,
        message: "does not load",
      }),
    );
    const left = await readdir(join(PROJECT_DIR, "node_modules", ".alepha"));
    expect(left.filter((it) => /\.(ndjson|xml)$/.test(it))).toEqual([]);
  });
});
