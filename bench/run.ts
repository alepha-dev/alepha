/** Runs the same work with Vite, Vitest and Oxc, then with Bun. See README.md. */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, platform, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values: flags } = parseArgs({
  options: {
    only: { type: "string", default: "lint,typecheck,test,build,dev" },
    match: { type: "string", default: "" },
    runs: { type: "string", default: "3" },
    now: { type: "boolean", default: false },
    dry: { type: "boolean", default: false },
  },
});
const only = new Set(flags.only.split(","));
const runs = Number(flags.runs);
const root = resolve(import.meta.dir, "..");
const vite = join(root, ".claude/worktrees/bench-vite");
const BIN = "framework/packages/alepha/src/bin/index.ts";
const BASE = readFileSync(join(import.meta.dir, "BASE"), "utf8").trim();
const APPS = { shop: "framework/apps/examples/shop", lore: "lore/apps/lore" };

type Side = "vite" | "bun";
const SIDES: Side[] = ["vite", "bun"];
const home = (side: Side) => (side === "vite" ? vite : root);
const cli = (side: Side, ...args: string[]) => [
  side === "vite" ? "node" : process.execPath,
  join(home(side), BIN),
  ...args,
];

interface Measure {
  name: string;
  side: Side;
  /** CPU use of the machine just before, from 0 to 1. */
  busyBefore: number;
  [key: string]: unknown;
}
const measures: Measure[] = [];
const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
const out = join(import.meta.dir, "results");

const usage = () => {
  let idle = 0;
  let total = 0;
  for (const { times } of cpus()) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total };
};
const busy = async (ms: number) => {
  const a = usage();
  await Bun.sleep(ms);
  const b = usage();
  return 1 - (b.idle - a.idle) / (b.total - a.total);
};
const onBattery = () =>
  platform() === "darwin" &&
  spawnSync("pmset", ["-g", "batt"])
    .stdout.toString()
    .includes("Battery Power");

/** Resolves once the machine did nothing for 20 seconds. */
const idle = async (): Promise<number> => {
  if (flags.now) return busy(1000);
  let calm = 0;
  let last = 1;
  let told = false;
  while (calm < 4) {
    last = await busy(5000);
    calm = last < 0.1 && !onBattery() ? calm + 1 : 0;
    if (calm === 0 && !told) {
      told = true;
      console.log(
        `  waiting for an idle machine (${Math.round(last * 100)}% busy)`,
      );
    }
  }
  return last;
};

/** No LOG_LEVEL here: with it, the specs that replace the logger fail. */
const run = async (
  cmd: string[],
  cwd: string,
  env: Record<string, string> = {},
) => {
  const s = performance.now();
  const p = Bun.spawn(cmd, {
    cwd,
    env: { ...process.env, TZ: "Europe/Paris", ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exit] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  const used = p.resourceUsage()!;
  return {
    ms: Math.round(performance.now() - s),
    cpuMs: Math.round(Number(used.cpuTime.total) / 1000),
    exit,
    text: (stdout + stderr).replace(/\x1b\[[0-9;]*m/g, ""),
  };
};

/** What a suite printed, to look at its failures afterwards. */
const keep = (suite: string, side: Side, text: string) =>
  Bun.write(
    join(out, `${stamp}-${suite.replace(/\W+/g, "-")}-${side}.log`),
    text,
  );

const median = (values: number[]) =>
  values.toSorted((a, b) => a - b)[values.length >> 1]!;

const report = () => {
  mkdirSync(out, { recursive: true });
  const meta = {
    base: BASE,
    bun: Bun.version,
    node: spawnSync("node", ["-v"]).stdout.toString().trim(),
    cpu: cpus()[0]?.model,
    cores: cpus().length,
    waitedForIdle: !flags.now,
  };
  writeFileSync(
    join(out, `${stamp}.json`),
    `${JSON.stringify({ ...meta, measures }, null, 2)}\n`,
  );
  const names = [...new Set(measures.map((it) => it.name))];
  const cell = (name: string, side: Side) => {
    const all = measures.filter((it) => it.name === name && it.side === side);
    if (!all.length) return "";
    return [...new Set(all.flatMap((it) => Object.keys(it)))]
      .filter((key) => !["name", "side", "busyBefore"].includes(key))
      .map((key) => {
        const values = all.map((it) => it[key]);
        return typeof values[0] === "number"
          ? `${key} ${median(values as number[])}`
          : `${key} ${values.at(-1)}`;
      })
      .join(", ");
  };
  writeFileSync(
    join(out, `${stamp}.md`),
    `${JSON.stringify(meta)}\n\n| Measure | Vite, Vitest, Oxc | Bun |\n| --- | --- | --- |\n${names
      .map((it) => `| ${it} | ${cell(it, "vite")} | ${cell(it, "bun")} |`)
      .join("\n")}\n`,
  );
};

const measure = async (
  name: string,
  times: number,
  work: (side: Side) => Promise<Record<string, unknown>>,
) => {
  if (!new RegExp(flags.match).test(name)) return;
  if (flags.dry) return console.log(`${name}, ${times} run(s) a side`);
  for (let i = 0; i < times; i++) {
    for (const side of i % 2 ? SIDES.toReversed() : SIDES) {
      const busyBefore = await idle();
      const result = await work(side);
      measures.push({ name, side, busyBefore, ...result });
      console.log(`${name} | ${side} | ${JSON.stringify(result)}`);
      report();
    }
  }
};

if (!flags.dry && !existsSync(join(vite, "node_modules"))) {
  console.log("Preparing the Vite side");
  for (const [cmd, cwd] of [
    [["git", "worktree", "add", "--detach", vite, BASE], root],
    [["yarn", "install", "--immutable"], vite],
  ] as const) {
    if (cmd[0] === "git" && existsSync(vite)) continue;
    const done = await run([...cmd], cwd);
    if (done.exit) throw new Error(done.text.slice(-2000));
  }
}

for (const command of ["lint", "typecheck"] as const) {
  if (!only.has(command)) continue;
  // `lint` runs from a product's root, where its config is.
  const folders =
    command === "lint"
      ? ["framework", "lore", "bay"]
      : ["framework/packages/alepha", "lore/apps/lore", "bay"];
  for (const cwd of folders) {
    await measure(`${command} ${cwd}`, runs, async (side) => {
      const { ms, cpuMs, exit } = await run(
        cli(side, command),
        join(home(side), cwd),
      );
      return { ms, cpuMs, exit };
    });
  }
}

if (only.has("test")) {
  const services = !!process.env.POSTGRES_TEST_URL;
  const suites = [
    ...(services
      ? [
          "framework/packages/alepha node",
          "framework/packages/@alepha/commerce node",
        ]
      : []),
    "framework/packages/alepha dom",
    "framework/packages/@alepha/ui dom",
    "lore/apps/lore node",
    "lore/apps/lore dom",
  ];
  for (const suite of suites) {
    const [path, kind] = suite.split(" ") as [string, string];
    const product = path.split("/")[0]!;
    const sub = path.slice(product.length + 1);
    const env: Record<string, string> =
      product === "lore" ? { DATABASE_URL: ":memory:" } : {};
    await measure(`test ${suite}`, 1, async (side) => {
      const cwd = join(home(side), product);
      if (side === "vite") {
        const { name } = await Bun.file(join(cwd, sub, "package.json")).json();
        const json = join(tmpdir(), `bench-${process.pid}.json`);
        const { ms, cpuMs } = await run(
          [
            "node",
            "../node_modules/vitest/vitest.mjs",
            "run",
            "--project",
            kind === "dom" ? `${name}:jsdom` : name,
            "--reporter=json",
            `--outputFile=${json}`,
          ],
          cwd,
          env,
        );
        const r = await Bun.file(json).json();
        await keep(suite, side, JSON.stringify(r));
        return { ms, cpuMs, pass: r.numPassedTests, fail: r.numFailedTests };
      }
      const list = join(tmpdir(), `bench-${process.pid}.txt`);
      const specs = spawnSync("git", ["ls-files", sub], { cwd })
        .stdout.toString()
        .split("\n")
        .filter((it) => /\.spec\.tsx?$/.test(it))
        .filter((it) =>
          kind === "dom"
            ? it.includes(".browser.spec.")
            : !/\.(browser|bun|broker)\.spec\.|\/e2e\//.test(it),
        );
      await Bun.write(list, `${specs.join("\n")}\n`);
      const setup = join(
        root,
        "framework/packages/alepha/src/testing/vitest/setup.ts",
      );
      const { ms, cpuMs, text } = await run(
        [
          process.execPath,
          "test",
          "--timeout",
          "10000",
          "--parallel",
          ...(kind === "dom"
            ? [
                "--conditions",
                "browser",
                "--environment",
                "jsdom",
                "--preload",
                setup,
              ]
            : []),
          "--files-from",
          list,
        ],
        cwd,
        env,
      );
      await keep(suite, side, text);
      const count = (word: string) =>
        Number(text.match(new RegExp(`^ *(\\d+) ${word}`, "m"))?.[1] ?? 0);
      return { ms, cpuMs, pass: count("pass"), fail: count("fail") };
    });
  }
}

if (only.has("build")) {
  for (const [app, path] of Object.entries(APPS)) {
    for (const runtime of ["bun", "workerd"]) {
      await measure(`build ${app} ${runtime}`, runs, async (side) => {
        const { ms, cpuMs, exit } = await run(
          cli(side, "build", "--runtime", runtime),
          join(home(side), path),
          { DATABASE_URL: ":memory:", LOG_LEVEL: "error" },
        );
        return { ms, cpuMs, exit };
      });
    }
  }
}

if (only.has("dev")) {
  const edits = {
    shop: ["src/web/Layout.tsx", "Atelier Aurore"],
    lore: [
      "../../packages/@lore/core/src/web/app/components/home/HomeWelcome.tsx",
      "lore-page-dots bg-background",
    ],
  };
  for (const [app, path] of Object.entries(APPS)) {
    const [file, text] = edits[app as keyof typeof edits] as [string, string];
    await measure(`dev ${app}`, runs, async (side) => {
      const done = await run(
        [
          "node",
          join(import.meta.dir, "dev.ts"),
          join(home(side), path),
          file,
          text,
          ...cli(side, "dev"),
        ],
        root,
      );
      if (done.exit)
        return { error: done.text.trim().split("\n").slice(-3).join(" ") };
      return JSON.parse(done.text.trim().split("\n").at(-1)!);
    });
  }
}
if (!flags.dry) console.log(`\nWritten to ${join(out, `${stamp}.md`)}`);
