/** One dev server run: node dev.ts <app dir> <file> <text in it> <command...>, printing one JSON line. */
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { chromium } from "playwright";

const [app, file, text, command, ...args] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
  ...string[],
];
const EDITS = 5;
const PORT = "3405";
const url = `http://localhost:${PORT}/`;
const path = join(app, file);
const source = readFileSync(path, "utf8");
if (!source.includes(text)) throw new Error(`"${text}" is not in ${file}`);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const median = (all: number[]) =>
  Math.round([...all].sort((a, b) => a - b)[all.length >> 1]!);
const get = async () => {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    return response.status === 200 ? await response.text() : "";
  } catch {
    return "";
  }
};
const until = async (check: () => Promise<boolean>) => {
  const start = performance.now();
  while (performance.now() - start < 120_000) {
    if (await check()) return performance.now() - start;
    await sleep(5);
  }
  throw new Error("Timed out");
};

const browser = await chromium.launch({ channel: "chromium" });
const start = performance.now();
const server = spawn(command, args, {
  cwd: app,
  detached: true,
  stdio: "ignore",
  env: { ...process.env, SERVER_PORT: PORT, DATABASE_URL: ":memory:" },
});
/** Memory and CPU time of the server and all its children. */
const processes = () => {
  let rss = 0;
  let cpu = 0;
  const table = execFileSync("ps", ["-axo", "pgid=,rss=,time="]).toString();
  for (const line of table.trim().split("\n")) {
    const [group, memory, time] = line.trim().split(/\s+/) as [
      string,
      string,
      string,
    ];
    if (Number(group) !== server.pid) continue;
    rss += Number(memory);
    cpu += time.split(/[-:]/).reduce((sum, it) => sum * 60 + Number(it), 0);
  }
  return { rss, cpu };
};
try {
  await until(async () => (await get()) !== "");
  const firstPageMs = Math.round(performance.now() - start);
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const open = async () => {
    await page.goto(url, { waitUntil: "commit" });
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll("a,button")].some((it) =>
          Object.keys(it).some((key) => key.startsWith("__react")),
        ),
      null,
      { polling: 10, timeout: 60_000 },
    );
  };
  await open();
  const hydratedMs = Math.round(performance.now() - start);
  await sleep(3000);

  const html: number[] = [];
  const reload: number[] = [];
  for (let i = 0; i < EDITS; i++) {
    writeFileSync(path, source.replace(text, `${text}zs${i}`));
    html.push(await until(async () => (await get()).includes(`${text}zs${i}`)));
    await sleep(1500);
    const edited = performance.now();
    writeFileSync(path, source.replace(text, `${text}zr${i}`));
    await until(async () => {
      await open();
      return (await page.content()).includes(`${text}zr${i}`);
    });
    reload.push(performance.now() - edited);
    await sleep(1500);
  }
  await page.close();
  await sleep(2000);
  // An agent at work: thirty edits, nobody looking.
  const before = processes();
  for (let i = 0; i < 30; i++) {
    writeFileSync(path, source.replace(text, `${text}zb${i}`));
    await sleep(300);
  }
  await sleep(3000);
  const after = processes();
  console.log(
    JSON.stringify({
      firstPageMs,
      hydratedMs,
      editToHtmlMs: median(html),
      editToReloadedPageMs: median(reload),
      cpuSecondsFor30UnseenEdits: Number((after.cpu - before.cpu).toFixed(1)),
      memoryMb: Math.round(after.rss / 1024),
      pageErrors: errors.length,
    }),
  );
} finally {
  writeFileSync(path, source);
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    // already gone
  }
  await browser.close();
}
process.exit(0);
