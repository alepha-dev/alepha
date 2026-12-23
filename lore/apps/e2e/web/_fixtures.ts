import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { test as base, expect } from "@playwright/test";
import { RuntimeViolationGuard } from "alepha/testing/playwright";

import { e2eWorkerPort } from "../../../../framework/scripts/playwright.port.ts";
import { ADMIN_EMAIL, ADMIN_PASSWORD, registerAndVerify } from "./_helpers.ts";

/**
 * The Lore app whose build every worker starts, `apps/lore` beside this
 * workspace, the way `cli/bay.e2e.spec.ts` finds it.
 */
const LORE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../lore");

/**
 * One Lore instance per Playwright worker, each on its own in-memory database.
 *
 * The suite used to share a single server started by `webServer`, which is why
 * `fullyParallel` had to stay off: 133 tests against one database, one realm
 * and one mail directory cannot safely interleave. Per worker, they can, and
 * the price turns out to be small. Measured: `bun dist` answers quickly and
 * holds modest RAM per worker.
 *
 * ⚠️ `bun dist` directly, never `yarn start`. That script is
 * `yarn build && bun dist`, so using it here would rebuild the app once per
 * worker. The build has to have happened already, which for `yarn v` it has.
 */
export interface LoreServer {
  url: string;
  port: number;
  dataDir: string;
}

const waitForServer = async (
  url: string,
  child: ChildProcess,
  log: () => string,
): Promise<void> => {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `Lore exited ${child.exitCode} before listening:\n${log()}`,
      );
    }
    try {
      // `/readyz`, never a page: the first page request of a built Lore
      // creates its page routes, and a probe of `/` would take that from
      // the test that means to make it (#Q3855).
      const res = await fetch(`${url}/readyz`, {
        signal: AbortSignal.timeout(1_000),
      });
      // The listener binds before start() ends, and answers 503 until the
      // server is ready: only another status means it is (#Q3414).
      if (res.status !== 503) {
        return;
      }
      await new Promise((r) => setTimeout(r, 25));
    } catch {
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  throw new Error(`Lore did not answer on ${url} within 60s:\n${log()}`);
};

/**
 * Boots one `bun dist` on its own port and in-memory database, and resolves
 * once it answers. `stop` kills it and removes its data directory, and runs by
 * itself when the server never answers or when this worker exits first: a setup
 * Playwright times out is left where it stands, its `finally` never reached
 * (#Q6210).
 *
 * `env` overrides the suite's environment, `EMAIL_ENABLED: "false"` for an
 * instance with no mail.
 */
export const startLore = async (
  port: number,
  dataDir: string,
  env: Record<string, string> = {},
): Promise<{ url: string; stop: () => void }> => {
  const url = `http://localhost:${port}`;
  const child = spawn("bun", ["dist"], {
    cwd: LORE_DIR,
    env: {
      ...process.env,
      SERVER_PORT: String(port),
      DATABASE_URL: ":memory:",
      DATA_DIR: dataDir,
      APP_SECRET: "e2e-test-secret",
      TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
      TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
      REGISTRATION_IP_MAX_ATTEMPTS: "1000",
      EMAIL_ENABLED: "true",
      // Discord channels post to memory, never discord.com (#Q3616).
      DISCORD_TRANSPORT: "memory",
      ADMIN_EMAIL,
      LOG_LEVEL: "warn",
      LOG_FORMAT: "json",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let output = "";
  child.stdout?.on("data", (d) => (output += d));
  child.stderr?.on("data", (d) => (output += d));

  const stop = () => {
    process.off("exit", stop);
    child.kill("SIGKILL");
    try {
      rmSync(dataDir, { recursive: true, force: true });
    } catch {}
  };
  process.once("exit", stop);

  try {
    await waitForServer(url, child, () => output.slice(-2000));
  } catch (error) {
    stop();
    throw error;
  }

  return { url, stop };
};

// biome-ignore lint: Playwright's shape for no extra test-scoped fixtures.
export const test = RuntimeViolationGuard.extend(
  base.extend<{}, { loreServer: LoreServer }>({
    loreServer: [
      async ({ browser }, use, workerInfo) => {
        const port = e2eWorkerPort("lore", workerInfo.workerIndex);
        const dataDir = mkdtempSync(
          join(tmpdir(), `lore-e2e-w${workerInfo.workerIndex}-`),
        );
        // The helpers read verification codes off disk, so they have to look in
        // THIS worker's mail directory rather than the framework default.
        process.env.LORE_E2E_DATA_DIR = dataDir;

        const { url, stop } = await startLore(port, dataDir);

        // The admin account, once per worker rather than once per run.
        // `global-setup.ts` did this against the single shared server; with a
        // server per worker, the realm that promotes ADMIN_EMAIL is per worker
        // too, so the account has to exist in each. Worker-scoped, so it costs
        // one registration per worker and not one per test.
        try {
          const context = await browser.newContext({ baseURL: url });
          const page = await context.newPage();
          await registerAndVerify(page, ADMIN_EMAIL, ADMIN_PASSWORD);
          await context.close();

          // Playwright's fixture callback, not React's `use`.
          // oxlint-disable-next-line react-hooks/rules-of-hooks
          await use({ url, port, dataDir });
        } finally {
          stop();
        }
      },
      { scope: "worker" },
    ],

    /**
     * Every spec's `baseURL` points at its own worker's instance.
     *
     * The disable below is a false positive, not a rule being dodged: `use` here
     * is Playwright's fixture callback, and `react-hooks/rules-of-hooks` matches
     * on the identifier's name alone.
     */
    baseURL: async ({ loreServer }, use) => {
      // oxlint-disable-next-line react-hooks/rules-of-hooks
      await use(loreServer.url);
    },
  }),
  {
    // Wall-clock INP spikes under parallel headless Chromium workers sharing CI
    // CPU cores; deterministic browser rules (ui.repeated-action,
    // ui.layout-shift, ui.hydration-mismatch) stay strictly enforced.
    ignore: ["ui.slow-interaction"],
  },
);

export { expect };
