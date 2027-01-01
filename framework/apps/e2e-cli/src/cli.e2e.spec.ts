/**
 * End-to-end tests for the Alepha CLI.
 *
 * These run against **the artifact npm would ship**, not the workspace.
 *
 * The distinction is the whole point. Inside the monorepo,
 * `node_modules/.bin/alepha` resolves to `packages/alepha/src/bin/index.ts`  -
 * raw TypeScript, type-stripped by node. What a user installs is
 * `dist/bin/index.js`, because `publishConfig` rewrites `main`, `types`, `bin`
 * and the whole `exports` map at publish time. Testing the first proves nothing
 * about the second.
 *
 * So each run packs the workspace with `yarn pack`  -  which applies
 * `publishConfig`, where `npm pack` does not  -  and installs the tarball into a
 * throwaway project. No registry, no Docker: the tarball is the same bytes the
 * registry would serve.
 *
 * The project lives in `.e2e-tmp/`, deliberately **outside** the `apps/**` and
 * `packages/**` workspace globs. It used to be `apps/tmp`, which yarn adopted as
 * a workspace member  -  with two consequences:
 *
 *   1. every run rewrote the root `yarn.lock` to register the scratch project;
 *   2. its `alepha` dependency resolved to the workspace, so the suite could
 *      never have caught a packaging bug.
 *
 * Moving it out fixes both. Note that moving it out is not enough on its own:
 * a plain `npm install` there pulls `alepha` from registry.npmjs.org  -  the
 * *previously published* version  -  and the suite would go green no matter what
 * the working tree does. Hence the tarball.
 *
 * Requires `yarn build` first (the tarball carries `dist/`). The repository
 * local verify pipeline does not build; `beforeAll` fails loudly otherwise.
 */
import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * A port nothing listens on right now. Fixed ports (15000-15002) sat outside
 * every documented band and made two worktrees running this suite at once
 * assert against each other's servers.
 */
const freePort = (): Promise<number> =>
  new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolvePort(port));
    });
  });

import { $error, AlephaError } from "alepha";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const thisFile = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(thisFile), "../../.."); // apps/e2e-cli/src -> monorepo root
// What the one install of the repository provides, wrangler among it.
const REPO_BIN = resolve(ROOT, "../node_modules/.bin");
// OUTSIDE the repository, unlike the other suites' `.e2e-tmp`: a project under
// it finds the repository's own Vite, Vitest and oxlint by walking up, and the
// CLI would never install the shared ones an app runs on (#Q6498). One
// directory per checkout, so two worktrees do not wipe each other's.
//
// A GitHub Windows runner has its temp folder on `C:`, where installing the
// packed tarballs passed 300 s, and the checkout on `D:`. `RUNNER_TEMP` is on
// `D:` too, beside the checkout and not in it (#Q6699).
const isWindows = process.platform === "win32";
const TEMP_DIR = (isWindows && process.env.RUNNER_TEMP) || tmpdir();
const WORK_DIR = join(
  realpathSync(TEMP_DIR),
  `alepha-e2e-cli-${createHash("sha256").update(ROOT).digest("hex").slice(0, 8)}`,
);
const TOOLS_DIR = join(WORK_DIR, "tools");
const TARBALL_DIR = join(WORK_DIR, "tarballs");
const PROJECT_DIR = join(WORK_DIR, "proj");

/**
 * The CLI as a consumer invokes it: the binary the tarball installed.
 *
 * Never `yarn alepha`  -  that would walk back up to the workspace copy and
 * quietly test the source again.
 */
const CLI = join(
  PROJECT_DIR,
  "node_modules",
  ".bin",
  isWindows ? "alepha.cmd" : "alepha",
);

/**
 * A command `run` stopped at its limit. It carries what the command had
 * printed: without it, a red run cannot say what it was waiting on.
 */
const CommandTimeoutError = $error({ name: "CommandTimeoutError" });

/**
 * Stop a command with everything it started. Every command here runs in a
 * shell, and ending the shell alone leaves its children running: on Windows
 * they also keep the project's files open.
 *
 * Off Windows the command must have been spawned `detached`, which gives it a
 * process group of its own.
 */
async function killTree(
  proc: ChildProcess,
  signal: NodeJS.Signals,
): Promise<void> {
  if (proc.pid === undefined) {
    return;
  }
  if (isWindows) {
    const killer = spawn("taskkill", ["/PID", String(proc.pid), "/T", "/F"], {
      stdio: "ignore",
      timeout: 10_000,
    });
    await new Promise<void>((resolvePromise) => {
      killer.once("close", () => resolvePromise());
      killer.once("error", () => resolvePromise());
    });
    return;
  }
  try {
    process.kill(-proc.pid, signal);
  } catch {
    proc.kill(signal);
  }
}

/**
 * Run a command and wait for completion.
 */
async function run(
  command: string,
  cwd: string,
  timeoutMs = isWindows ? 180_000 : 120_000,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    const proc = spawn(command, [], {
      cwd,
      shell: true,
      detached: !isWindows,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        NODE_ENV: "development",
        FORCE_COLOR: "0",
        NO_COLOR: "1",
        // An agent session implies `--verbose` (see CliProvider), which buries
        // the assertions under trace logs. These tests are the consumer's view.
        CLAUDECODE: "",
        YARN_ENABLE_IMMUTABLE_INSTALLS: "false",
      },
    });

    let stdout = "";
    let stderr = "";

    proc.stdout?.on("data", (data) => {
      stdout += data.toString();
    });

    proc.stderr?.on("data", (data) => {
      stderr += data.toString();
    });

    let timedOut = false;
    const timeout = setTimeout(() => {
      // Set before the kill: on Windows the shell closes before `taskkill`
      // does, and its exit code would pass for the command's own.
      timedOut = true;
      const error = new CommandTimeoutError(
        `Command timed out after ${timeoutMs / 1000} s: ${command}\n` +
          `Stdout: ${stdout.slice(-10_000)}\nStderr: ${stderr.slice(-10_000)}`,
      );
      void killTree(proc, "SIGKILL").then(() => reject(error));
    }, timeoutMs);

    proc.on("close", (code) => {
      if (timedOut) {
        return;
      }
      clearTimeout(timeout);
      resolvePromise({ exitCode: code ?? 1, stdout, stderr });
    });

    proc.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });
}

/**
 * `npm install` of a packed tarball, bounded against a stall (#Q6563).
 *
 * A Windows runner once spent its whole limit here without a word. npm waits
 * 300 s on a dead connection before it tries again, so an install that hangs
 * is stopped and started over, once. One that exits with an error is not: that
 * is a packaging bug. `--loglevel=http --timing` prints each download and each
 * extraction, which tells a stalled registry from a slow disk.
 */
async function npmInstall(
  args: string,
  cwd: string,
  timeoutMs = isWindows ? 300_000 : 120_000,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const command = `npm install --loglevel=http --timing ${args}`;
  try {
    return await run(command, cwd, timeoutMs);
  } catch (error) {
    if (!(error instanceof CommandTimeoutError)) {
      throw error;
    }
    // Printed even when the second try passes, or the stall is never explained.
    console.warn(`${error.message}\n\nInstalling once more.`);
    // Files the first try left half written. Windows lets go of them late.
    await rm(join(cwd, "node_modules"), {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 500,
    });
    return await run(command, cwd, timeoutMs);
  }
}

/**
 * Start a long-running process and return a handle.
 */
function startProcess(
  command: string,
  cwd: string,
  env: Record<string, string> = {},
): {
  process: ChildProcess;
  stdout: () => string;
  stderr: () => string;
  kill: () => Promise<void>;
  waitForOutput: (pattern: RegExp, timeout?: number) => Promise<void>;
} {
  let stdout = "";
  let stderr = "";

  const proc = spawn(command, [], {
    cwd,
    shell: true,
    detached: !isWindows,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      NODE_ENV: "development",
      FORCE_COLOR: "0",
      NO_COLOR: "1",
      CLAUDECODE: "",
      YARN_ENABLE_IMMUTABLE_INSTALLS: "false",
      ...env,
    },
  });

  proc.stdout?.on("data", (data) => {
    stdout += data.toString();
  });

  proc.stderr?.on("data", (data) => {
    stderr += data.toString();
  });

  return {
    process: proc,
    stdout: () => stdout,
    stderr: () => stderr,
    kill: async () => {
      await killTree(proc, "SIGTERM");
      // Wait for cleanup (Windows needs more time to release file handles)
      await new Promise((r) => setTimeout(r, isWindows ? 3000 : 500));
    },
    waitForOutput: (pattern: RegExp, timeout = 30_000) => {
      return new Promise((resolvePromise, reject) => {
        const startTime = Date.now();
        const check = () => {
          if (pattern.test(stdout + stderr)) {
            resolvePromise();
            return;
          }
          if (Date.now() - startTime > timeout) {
            reject(
              new Error(
                `Timeout waiting for pattern: ${pattern}\nStdout: ${stdout}\nStderr: ${stderr}`,
              ),
            );
            return;
          }
          setTimeout(check, 100);
        };
        check();
      });
    },
  };
}

/**
 * Fetch with retry for server startup.
 */
async function fetchWithRetry(
  url: string,
  maxRetries = 10,
  delay = 500,
): Promise<Response> {
  let lastError: Error | undefined;
  for (let i = 0; i < maxRetries; i++) {
    try {
      return await fetch(url);
    } catch (err) {
      lastError = err as Error;
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastError ?? new Error(`Failed to fetch ${url}`);
}

/**
 * An MCP client over a child's stdio, the way an agent starts `alepha mcp`:
 * newline-delimited JSON-RPC, one request at a time.
 */
function startMcp(
  command: string,
  cwd: string,
  env: Record<string, string>,
): {
  request: (method: string, params?: unknown) => Promise<any>;
  tool: (name: string, args?: Record<string, unknown>) => Promise<string>;
  stderr: () => string;
  noise: () => string[];
  kill: () => void;
} {
  const proc = spawn(command, [], {
    cwd,
    shell: true,
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      NODE_ENV: "development",
      FORCE_COLOR: "0",
      NO_COLOR: "1",
      CLAUDECODE: "",
      ...env,
    },
  });
  let buffer = "";
  let stderr = "";
  let nextId = 1;
  const noise: string[] = [];
  const pending = new Map<number, (message: any) => void>();
  proc.stderr?.on("data", (data) => {
    stderr += data.toString();
  });
  proc.stdout?.on("data", (data) => {
    buffer += data.toString();
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
      if (!line) continue;
      let message: any;
      try {
        message = JSON.parse(line);
      } catch {
        // Anything but a protocol message on stdout breaks a real client.
        noise.push(line);
        continue;
      }
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    }
  });

  const request = (method: string, params?: unknown): Promise<any> =>
    new Promise((resolveMessage, reject) => {
      const id = nextId++;
      const timer = setTimeout(
        () => reject(new Error(`MCP ${method} timed out\n${stderr}`)),
        60_000,
      );
      pending.set(id, (message) => {
        clearTimeout(timer);
        resolveMessage(message);
      });
      proc.stdin?.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
      );
    });

  return {
    request,
    tool: async (name, args = {}) => {
      const message = await request("tools/call", { name, arguments: args });
      return (message.result?.content ?? [])
        .map((block: { text?: string }) => block.text ?? "")
        .join("\n");
    },
    stderr: () => stderr,
    noise: () => noise,
    kill: () => {
      proc.stdin?.end();
      proc.kill("SIGTERM");
    },
  };
}

describe("Alepha CLI E2E", () => {
  beforeAll(async () => {
    // Empty at first, whatever this machine already has in `~/.cache`.
    process.env.ALEPHA_TOOLS_DIR = TOOLS_DIR;
    if (existsSync(WORK_DIR)) {
      await rm(WORK_DIR, { recursive: true, force: true });
    }

    // `yarn pack` ships `dist/`. Without a build the tarball is an empty shell
    // and every assertion below fails for a reason that has nothing to do with
    // the CLI, so say the real thing here.
    if (!existsSync(join(ROOT, "packages/alepha/dist/bin/index.js"))) {
      throw new Error(
        "packages/alepha/dist is missing  -  run `yarn build` before `yarn e2e-cli`.\n" +
          "These tests install a packed tarball, and the tarball carries dist/.",
      );
    }
    // The docs pages come from the same `yarn build` (`package:docs`).
    if (
      !existsSync(join(ROOT, "packages/alepha/docs/guides-introduction.md"))
    ) {
      throw new Error(
        "packages/alepha/docs is missing  -  run `yarn build` before `yarn e2e-cli`.",
      );
    }

    await mkdir(TARBALL_DIR, { recursive: true });
    await mkdir(PROJECT_DIR, { recursive: true });

    // `yarn pack`, not `npm pack`: the `publishConfig` overrides that repoint
    // `main`/`types`/`bin`/`exports` at `dist/` are a yarn extension, and npm
    // ignores them. An npm-packed tarball would still point at `src/*.ts` and
    // would not be what the registry serves.
    const tarball = join(TARBALL_DIR, "alepha.tgz");
    const packed = await run(
      `yarn workspace alepha pack -o "${tarball}"`,
      ROOT,
    );
    if (packed.exitCode !== 0 || !existsSync(tarball)) {
      throw new Error(
        `Failed to pack alepha:\n${packed.stdout}\n${packed.stderr}`,
      );
    }

    await writeFile(
      join(PROJECT_DIR, "package.json"),
      `${JSON.stringify({ name: "e2e-consumer", version: "1.0.0", private: true }, null, 2)}\n`,
    );

    const installed = await npmInstall(`"${tarball}"`, PROJECT_DIR);
    if (installed.exitCode !== 0) {
      throw new Error(
        `Failed to install the packed tarball:\n${installed.stdout}\n${installed.stderr}`,
      );
    }
    // Packing, then two tries of the install, each at its own limit.
  }, 900_000);

  afterAll(async () => {
    // Skip cleanup on Windows CI - runners are ephemeral and EBUSY errors are common
    if (isWindows && process.env.CI) {
      return;
    }
    if (existsSync(WORK_DIR)) {
      await rm(WORK_DIR, { recursive: true, force: true });
    }
  });

  describe("the installed package", () => {
    it("exposes a runnable bin from dist, not src", async () => {
      const pkg = JSON.parse(
        await readFile(
          join(PROJECT_DIR, "node_modules/alepha/package.json"),
          "utf-8",
        ),
      );

      // If `publishConfig` had not been applied these would still say `src/`,
      // which is the single failure mode that breaks every consumer at once.
      expect(pkg.bin).toContain("dist/");
      expect(pkg.main).toContain("dist/");
      expect(pkg.types).toContain("dist/");

      const result = await run(`"${CLI}" --version`, PROJECT_DIR);
      expect(result.exitCode).toBe(0);

      // Exactly the version and nothing else. `VERSION=$(alepha --version)` is
      // the whole point: this used to be a timestamped, coloured, two-line log
      // entry whose shape followed `LOG_FORMAT`, so no script could parse it.
      // Not piped through a terminal here, so the runtime line is suppressed
      // and no escape sequence survives.
      expect(result.stdout).toMatch(/^\d+\.\d+\.\d+\n$/);
      expect(result.stderr).toBe("");
    });

    it("ships the docs pages of its version, linked to each other and not to the site", async () => {
      // `yarn build` copies them in (`package:docs`, #Q2755), so an agent
      // reads the docs of the installed version from node_modules.
      const docsDir = join(PROJECT_DIR, "node_modules/alepha/docs");
      const files = await readdir(docsDir);
      expect(files).toContain("guides-introduction.md");
      expect(files).toContain("reference-primitives-$entity.md");

      const page = await readFile(
        join(docsDir, "reference-primitives-$entity.md"),
        "utf-8",
      );
      expect(page).toMatch(
        /^---\nslug: "reference-primitives-\$entity"\ntitle: "\$entity"\nsummary: ".+"\npackage: "alepha"\nsection: "reference"\n---\n/,
      );

      // Every relative link lands on a page the tarball carries, and none
      // goes back to alepha.dev/docs, which documents another version.
      for (const file of files) {
        const body = await readFile(join(docsDir, file), "utf-8");
        expect(body).not.toMatch(/\]\((https:\/\/alepha\.dev)?\/docs\//);
        for (const [, target] of body.matchAll(/\]\(\.\/([^)#]+\.md)/g)) {
          expect(files, `${file} links to ${target}`).toContain(target);
        }
      }
    });

    it("prints the installed docs with alepha docs: the index, a page, a grep", async () => {
      // Only `alepha` is installed here, so the index names no @alepha/ui page.
      const index = await run(`"${CLI}" docs`, PROJECT_DIR);
      expect(index.exitCode).toBe(0);
      expect(index.stdout).toMatch(/^# Alepha docs\n/);
      expect(index.stdout).toContain("- guides-introduction (Introduction)");
      expect(index.stdout).not.toContain("@alepha/ui@");
      expect(index.stdout).not.toContain(String.fromCharCode(27));

      // `run` goes through the platform's shell: `sh` would expand a bare
      // `$entity`, and `cmd.exe` keeps single quotes as part of the argument
      // while leaving `$` alone (#Q3726).
      const entityArg = isWindows ? "$entity" : "'$entity'";
      const entity = await run(`"${CLI}" docs ${entityArg}`, PROJECT_DIR);
      expect(entity.exitCode).toBe(0);
      expect(entity.stdout).toMatch(/^# \$entity\n/);

      const grep = await run(`"${CLI}" docs --grep paginate`, PROJECT_DIR);
      expect(grep.exitCode).toBe(0);
      expect(grep.stdout).toMatch(/^[a-z$-]+:\d+: .*paginate/im);

      const miss = await run(`"${CLI}" docs entty`, PROJECT_DIR);
      expect(miss.exitCode).toBe(1);
      expect(miss.stdout).toContain("- reference-primitives-$entity");
    });

    it("resolves every subpath its exports map declares", async () => {
      // Reaches for each condition's target on disk as well as importing the
      // one node picks: a broken `browser`, `workerd` or `bun` entry is
      // invisible to a plain import but breaks the bundler that asks for it.
      const probe = `
        const { createRequire } = require("node:module");
        const { existsSync } = require("node:fs");
        const { dirname, join } = require("node:path");
        const req = createRequire(process.cwd() + "/probe.js");
        const pkgPath = req.resolve("alepha/package.json");
        const pkg = req(pkgPath);
        const dir = dirname(pkgPath);
        const missing = [];
        const failed = [];
        (async () => {
          for (const sub of Object.keys(pkg.exports)) {
            if (sub === "./package.json" || sub === "./tsconfig.base") continue;
            const entry = pkg.exports[sub];
            if (entry && typeof entry === "object") {
              for (const [cond, target] of Object.entries(entry)) {
                if (typeof target === "string" && !existsSync(join(dir, target))) {
                  missing.push(sub + " [" + cond + "] -> " + target);
                }
              }
            }
            const spec = sub === "." ? "alepha" : "alepha/" + sub.slice(2);
            try { await import(spec); } catch (err) { failed.push(spec + " " + err.code); }
          }
          console.log(JSON.stringify({ missing, failed }));
        })();
      `;
      // An app of its own, with the packages some entries leave to the app:
      // `init` has to find the other one bare.
      const dir = join(WORK_DIR, "exports");
      await mkdir(dir);
      const { devDependencies } = JSON.parse(
        await readFile(join(ROOT, "packages/alepha/package.json"), "utf-8"),
      );
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          private: true,
          dependencies: {
            alepha: `file:${join(TARBALL_DIR, "alepha.tgz")}`,
            ...Object.fromEntries(
              [
                "@faker-js/faker",
                "@playwright/test",
                "@testing-library/dom",
                "@testing-library/react",
                "react",
                "react-dom",
              ].map((name) => [name, devDependencies[name]]),
            ),
          },
        }),
      );
      const installed = await npmInstall("--ignore-scripts", dir);
      expect(installed.exitCode, installed.stderr).toBe(0);
      await writeFile(join(dir, "probe.cjs"), probe);

      const result = await run("node probe.cjs", dir);
      const report = JSON.parse(
        result.stdout.trim().split("\n").pop() as string,
      );

      expect(report.missing).toEqual([]);
      expect(report.failed).toEqual([]);
    }, 900_000);

    it("ships every file a dist module names with new URL(literal, import.meta.url)", async () => {
      // The bundler never follows these: a file reached this way at runtime
      // has to be copied next to its entry by the build. `jsdomProject` named
      // a `setup.ts` absent from the 0.32.0 tarball, and the monorepo, which
      // resolves `src/`, never noticed. Comment lines are skipped: a JSDoc
      // describing the idiom is not a reference.
      const dist = join(PROJECT_DIR, "node_modules/alepha/dist");
      const pattern =
        /new URL\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url\s*\)/g;
      const missing: string[] = [];
      const walk = async (dir: string): Promise<void> => {
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          const path = join(dir, entry.name);
          if (entry.isDirectory()) {
            await walk(path);
            continue;
          }
          if (!entry.name.endsWith(".js")) continue;
          for (const line of (await readFile(path, "utf-8")).split("\n")) {
            const trimmed = line.trim();
            if (trimmed.startsWith("*") || trimmed.startsWith("//")) continue;
            for (const match of line.matchAll(pattern)) {
              const target = resolve(dirname(path), match[1]);
              if (!existsSync(target)) {
                missing.push(`${path.slice(dist.length + 1)} -> ${match[1]}`);
              }
            }
          }
        }
      };
      await walk(dist);

      expect(missing).toEqual([]);
    });

    it("does not export the CLI entry point", async () => {
      // `alepha/bin` boots Alepha and runs a command as a side effect of being
      // loaded, so exporting it meant any tool walking the map launched the CLI.
      await writeFile(
        join(PROJECT_DIR, "bin-probe.cjs"),
        `import("alepha/bin").then(() => console.log("IMPORTED")).catch((e) => console.log(e.code));`,
      );

      const result = await run("node bin-probe.cjs", PROJECT_DIR);
      await rm(join(PROJECT_DIR, "bin-probe.cjs"));
      expect(result.stdout).toContain("ERR_PACKAGE_PATH_NOT_EXPORTED");
    });
  });

  describe("init", () => {
    it("scaffolds a full project", async () => {
      const result = await run(`"${CLI}" init`, PROJECT_DIR);

      if (result.exitCode !== 0) {
        console.log("INIT FAILED:");
        console.log("stdout:", result.stdout.slice(-2000));
        console.log("stderr:", result.stderr);
      }

      expect(result.exitCode).toBe(0);
      // `--api` / `--react` were removed when init moved to a single project
      // shape; the scaffold now always contains both `src/api` and `src/web`.
      expect(existsSync(join(PROJECT_DIR, "src/main.server.ts"))).toBe(true);
      expect(existsSync(join(PROJECT_DIR, "src/api/index.ts"))).toBe(true);
      expect(existsSync(join(PROJECT_DIR, "src/web/index.ts"))).toBe(true);
      // Test scaffolding is now always-on (vitest comes with alepha).
      expect(existsSync(join(PROJECT_DIR, "test/dummy.spec.ts"))).toBe(true);
    });

    it("writes the .env.example its .gitignore promises", async () => {
      // The generated `.gitignore` carries `!.env.example`, and `APP_SECRET` is
      // a hard stop in production  -  so the file has to exist, and has to name
      // that variable.
      const envExample = await readFile(
        join(PROJECT_DIR, ".env.example"),
        "utf-8",
      );
      expect(envExample).toContain("APP_SECRET");

      const gitignore = await readFile(
        join(PROJECT_DIR, ".gitignore"),
        "utf-8",
      );
      expect(gitignore).toContain("!.env.example");
    });

    it("keeps the locally packed alepha rather than the published one", async () => {
      // Guards the trap this suite was rebuilt around: init runs its own
      // `npm install`, and if that swapped in registry.npmjs.org's copy, every
      // test above would pass against the previous release instead of the
      // working tree.
      const lock = JSON.parse(
        await readFile(join(PROJECT_DIR, "package-lock.json"), "utf-8"),
      );
      expect(lock.packages["node_modules/alepha"].resolved).toContain(
        "alepha.tgz",
      );
    });

    it("installs the build tools once for the machine, and links what specs import", async () => {
      const modules = join(PROJECT_DIR, "node_modules");
      const isLink = async (name: string) =>
        (
          await lstat(join(modules, name)).catch(() => undefined)
        )?.isSymbolicLink() ?? false;

      // `init` ends on a lint, the first command to need them.
      expect(await readdir(TOOLS_DIR)).toHaveLength(1);
      for (const name of [
        "@playwright/test",
        "vite",
        "vitest",
        "oxlint",
        "oxfmt",
      ]) {
        expect([name, await isLink(name)]).toEqual([name, true]);
      }
      expect(existsSync(join(modules, "tsrs"))).toBe(false);

      // npm removes what its lockfile does not list; the next command puts
      // the links back, and the tools themselves are still there.
      expect((await run("npm install", PROJECT_DIR)).exitCode).toBe(0);
      expect(await isLink("vitest")).toBe(false);
      const result = await run(`"${CLI}" typecheck`, PROJECT_DIR);
      expect(result.stdout + result.stderr).not.toContain("Installing Vite");
      expect(result.exitCode).toBe(0);
      expect(await isLink("vitest")).toBe(true);
    }, 400_000);

    it("lets two commands start together on a machine with no tools yet", async () => {
      const empty = join(WORK_DIR, "tools-race");
      process.env.ALEPHA_TOOLS_DIR = empty;
      try {
        const results = await Promise.all([
          run(`"${CLI}" check`, PROJECT_DIR),
          run(`"${CLI}" typecheck`, PROJECT_DIR),
        ]);

        expect(results.map((it) => it.exitCode)).toEqual([0, 0]);
        expect(results.map((it) => it.stdout + it.stderr).join()).toContain(
          "Installing Vite",
        );
        expect(await readdir(empty)).toHaveLength(1);
      } finally {
        process.env.ALEPHA_TOOLS_DIR = TOOLS_DIR;
      }
    }, 240_000);

    it("passes alepha check as scaffolded", async () => {
      const result = await run(`"${CLI}" check`, PROJECT_DIR);
      expect(result.stdout + result.stderr).toContain("No convention finding");
      expect(result.exitCode).toBe(0);
    });

    it("fails alepha verify at the check step on a planted Date.now()", async () => {
      // Stops at `check`, before typecheck and build: the case costs a clean
      // and a lint. The file is restored for the suites that follow.
      const controller = join(
        PROJECT_DIR,
        "src/api/controllers/HelloController.ts",
      );
      const original = await readFile(controller, "utf-8");
      await writeFile(
        controller,
        original.replace(
          "export class HelloController {\n",
          "export class HelloController {\n  startedAt = Date.now();\n",
        ),
      );
      try {
        const result = await run(`"${CLI}" verify`, PROJECT_DIR);
        const output = result.stdout + result.stderr;
        expect(result.exitCode).not.toBe(0);
        expect(output).toContain(
          "src/api/controllers/HelloController.ts:6  no-date-now",
        );
        expect(output).not.toContain("alepha typecheck");
      } finally {
        await writeFile(controller, original);
      }
    });
  });

  /**
   * `alepha init --preset=saas` against a packed `@alepha/ui`.
   *
   * The preset writes imports of `@alepha/ui/account`, `/admin` and `/auth`
   * into every new project, and the default preset above adds no `@alepha/ui`
   * at all, so without this nothing anywhere compiled what a saas scaffold is
   * made of. `init-preset.spec.ts` resolves those specifiers against the
   * workspace's DEV exports map; only a tarball carries the PUBLISH map, and a
   * subpath missing from that one is invisible in the monorepo (it is how the
   * `.ts` subpaths went missing from the package for weeks).
   *
   * Its own project, beside the default one rather than on top of it: the
   * suites below drive the default scaffold and must not inherit three routers.
   */
  describe("init --preset=saas", () => {
    const SAAS_DIR = join(WORK_DIR, "saas");
    const SAAS_CLI = join(
      SAAS_DIR,
      "node_modules",
      ".bin",
      isWindows ? "alepha.cmd" : "alepha",
    );
    const uiTarball = join(TARBALL_DIR, "alepha-ui.tgz");

    beforeAll(async () => {
      if (!existsSync(join(ROOT, "packages/@alepha/ui/dist/core/index.js"))) {
        throw new Error(
          "packages/@alepha/ui/dist is missing  -  run `yarn build` before `yarn e2e-cli`.\n" +
            "The saas case installs a packed @alepha/ui, and the tarball carries dist/.",
        );
      }

      const packed = await run(
        `yarn workspace @alepha/ui pack -o "${uiTarball}"`,
        ROOT,
      );
      if (packed.exitCode !== 0 || !existsSync(uiTarball)) {
        throw new Error(
          `Failed to pack @alepha/ui:\n${packed.stdout}\n${packed.stderr}`,
        );
      }

      await mkdir(SAAS_DIR, { recursive: true });
      await writeFile(
        join(SAAS_DIR, "package.json"),
        `${JSON.stringify({ name: "e2e-saas", version: "1.0.0", private: true }, null, 2)}\n`,
      );

      // `@alepha/ui/markdown-editor` asks for CodeMirror as optional peers.
      const { peerDependencies } = JSON.parse(
        await readFile(join(ROOT, "packages/@alepha/ui/package.json"), "utf-8"),
      ) as { peerDependencies: Record<string, string> };
      const editorPeers = Object.entries(peerDependencies)
        .filter(([name]) => /^@(codemirror|lezer)\//.test(name))
        .map(([name, range]) => `"${name}@${range}"`)
        .join(" ");

      // Both tarballs in one install, so npm never has to reach the registry
      // for `@alepha/ui`'s `alepha` peer.
      const installed = await npmInstall(
        `"${join(TARBALL_DIR, "alepha.tgz")}" "${uiTarball}" ${editorPeers}`,
        SAAS_DIR,
        300_000,
      );
      if (installed.exitCode !== 0) {
        throw new Error(
          `Failed to install the packed tarballs:\n${installed.stdout}\n${installed.stderr}`,
        );
      }
    }, 900_000);

    it("scaffolds the three routers from their module subpaths", async () => {
      const result = await run(
        `"${SAAS_CLI}" init --preset=saas`,
        SAAS_DIR,
        300_000,
      );

      if (result.exitCode !== 0) {
        console.log("SAAS INIT FAILED:");
        console.log("stdout:", result.stdout.slice(-2000));
        console.log("stderr:", result.stderr);
      }

      expect(result.exitCode).toBe(0);
      const web = await readFile(join(SAAS_DIR, "src/web/index.ts"), "utf-8");
      expect(web).toContain('from "@alepha/ui/account"');
      expect(web).toContain('from "@alepha/ui/admin"');
      expect(web).toContain('from "@alepha/ui/auth"');
      // A root shell like /admin: nothing adopts its layout.
      const router = await readFile(
        join(SAAS_DIR, "src/web/AppRouter.ts"),
        "utf-8",
      );
      expect(router).not.toContain("account.layout");
    });

    it("keeps both locally packed packages rather than the published ones", async () => {
      // init adds `@alepha/ui@^<version>` and runs its own `npm install`; had
      // that swapped in the registry copy, the build below would prove the
      // previous release instead of this tree.
      const lock = JSON.parse(
        await readFile(join(SAAS_DIR, "package-lock.json"), "utf-8"),
      );
      expect(lock.packages["node_modules/alepha"].resolved).toContain(
        "alepha.tgz",
      );
      expect(lock.packages["node_modules/@alepha/ui"].resolved).toContain(
        "alepha-ui.tgz",
      );
    });

    /**
     * Init freezes the schema it scaffolded, and `migrations check` must agree
     * with it. `create` runs in drizzle-kit's own process, where `alepha` is
     * this installed package and Vite SSR externalizes the app's imports of
     * it: the ORM classes `importFromAppGraph` returned there were a second
     * copy of `alepha/orm`, so the migration held `alepha_sequences` alone and
     * every saas project failed its own `verify` (#Q2641). Asking `create`
     * again proves nothing, since it is the half that was blind.
     */
    it("freezes every table of the scaffold in the initial migration", async () => {
      const migrations = join(SAAS_DIR, "migrations", "sqlite");
      const [initial] = await readdir(migrations);
      const sql = await readFile(
        join(migrations, initial, "migration.sql"),
        "utf-8",
      );
      for (const table of [
        "users",
        "sessions",
        "identities",
        "job_executions",
      ]) {
        expect(sql).toContain(`CREATE TABLE \`${table}\``);
      }

      const result = await run(
        `"${SAAS_CLI}" db migrations check`,
        SAAS_DIR,
        300_000,
      );

      if (result.exitCode !== 0) {
        console.log("SAAS MIGRATIONS CHECK:", result.stdout.slice(-3000));
        console.log(
          "SAAS MIGRATIONS CHECK STDERR:",
          result.stderr.slice(-3000),
        );
      }

      expect(result.exitCode).toBe(0);
    });

    it("builds", async () => {
      const result = await run(`"${SAAS_CLI}" build`, SAAS_DIR, 300_000);

      if (result.exitCode !== 0) {
        console.log("SAAS BUILD OUTPUT:", result.stdout.slice(-3000));
        console.log("SAAS BUILD STDERR:", result.stderr.slice(-3000));
      }

      expect(result.exitCode).toBe(0);
      expect(existsSync(join(SAAS_DIR, "dist/index.node.js"))).toBe(true);
    });

    // The Workers one is what proves the derived config: only wrangler reads it.
    it.each(
      ["node", "bun", "workerd"].filter((it) => it !== "workerd" || !isWindows),
    )(
      "previews the production build on %s with no setup, and not production's database",
      async (runtime) => {
        const envFile = join(SAAS_DIR, ".env.production");
        await writeFile(
          envFile,
          "DATABASE_URL=postgres://prod@127.0.0.1:1/p\n",
        );
        const port = await freePort();
        const flag = runtime === "node" ? "" : ` --runtime ${runtime}`;
        const server = startProcess(
          `"${SAAS_CLI}" preview --port ${port}${flag}`,
          SAAS_DIR,
          // The project has no wrangler of its own: the repository's.
          { PATH: [process.env.PATH, REPO_BIN].join(delimiter) },
        );
        try {
          // It builds first, and is ready once the migrations are done.
          await server.waitForOutput(
            runtime === "workerd" ? /Ready on/ : /App is now ready/,
            240_000,
          );
          const page = await fetchWithRetry(
            `http://localhost:${port}/`,
            30,
            500,
          );
          expect(page.status).toBe(200);
          if (runtime !== "workerd") {
            const data = "node_modules/.alepha/preview/sqlite.db";
            expect(existsSync(join(SAAS_DIR, data))).toBe(true);
          }
        } finally {
          await server.kill();
          await rm(envFile, { force: true });
        }
      },
      300_000,
    );

    /**
     * `MarkdownView.js` and the editor's toolbars import a stylesheet. The dev
     * server left npm packages to Node on the server, and Node refuses a
     * `.css`: the page crashed under `alepha dev` while the build was fine.
     * Only an installed package shows it, since Vite transforms linked source
     * (#Q6700).
     *
     * `AuthRouter` stays mounted, and its pages are drawn by `@alepha/ui` as
     * well: `/auth/login` proves the package still shares one React and one
     * container with the app.
     */
    it("serves pages of @alepha/ui that import a stylesheet under alepha dev", async () => {
      const routerFile = join(SAAS_DIR, "src/web/AppRouter.ts");
      const router = await readFile(routerFile, "utf-8");
      const pages = {
        markdown: `import { MarkdownView } from "@alepha/ui/markdown";

export default () => <MarkdownView content={"**seen-markdown**"} />;
`,
        editor: `import { MarkdownFormatToolbar } from "@alepha/ui/markdown-editor";

export default () => <MarkdownFormatToolbar view={null as never} />;
`,
        ai: `import { AiChat } from "@alepha/ui/ai";

export default () => <p>seen-ai {typeof AiChat}</p>;
`,
      };
      const names = Object.keys(pages) as Array<keyof typeof pages>;
      const component = (name: string) =>
        join(SAAS_DIR, `src/web/components/Css-${name}.tsx`);

      for (const name of names) {
        await writeFile(component(name), pages[name]);
      }
      await writeFile(
        routerFile,
        router.replace(
          /\}\s*$/,
          `${names
            .map(
              (name) => `
  ${name} = $page({
    path: "/css-${name}",
    lazy: () => import("./components/Css-${name}.tsx"),
  });
`,
            )
            .join("")}}\n`,
        ),
      );

      const port = await freePort();
      const devServer = startProcess(`"${SAAS_CLI}" dev`, SAAS_DIR, {
        SERVER_PORT: String(port),
      });
      try {
        await devServer.waitForOutput(/alepha dev: ready/, 60_000);
        for (const [path, text] of [
          ["/css-markdown", "<strong>seen-markdown</strong>"],
          ["/css-editor", 'data-testid="markdown-format-toolbar"'],
          ["/css-ai", "seen-ai"],
          ["/auth/login", "<form"],
        ]) {
          const response = await fetchWithRetry(
            `http://localhost:${port}${path}`,
          );
          const html = await response.text();
          expect([path, response.status]).toEqual([path, 200]);
          expect(html).toContain(text);
        }
      } catch (error) {
        throw new AlephaError(
          `${error instanceof Error ? error.message : String(error)}\n${devServer.stdout()}\n${devServer.stderr()}`,
        );
      } finally {
        await devServer.kill();
        await writeFile(routerFile, router);
        for (const name of names) {
          await rm(component(name), { force: true });
        }
      }
    }, 300_000);

    /**
     * With no Playwright in the project, on the packed `alepha`. The `.env` is
     * the trap: a run that read it would fail to start on that database.
     */
    it("runs browser tests with alepha e2e, away from the project's .env", async () => {
      const envFile = join(SAAS_DIR, ".env");
      const env = existsSync(envFile) ? await readFile(envFile, "utf-8") : null;
      const configFile = join(SAAS_DIR, "alepha.config.ts");
      const config = existsSync(configFile)
        ? await readFile(configFile, "utf-8")
        : null;
      await writeFile(envFile, "DATABASE_URL=postgres://dev@127.0.0.1:1/dev\n");
      await writeFile(
        configFile,
        `import { defineConfig } from "alepha/cli/config";

export default defineConfig({
  e2e: { playwright: { use: { storageState: "e2e/.auth.json" } } },
});
`,
      );
      await mkdir(join(SAAS_DIR, "e2e"), { recursive: true });
      await writeFile(
        join(SAAS_DIR, "e2e/auth.setup.ts"),
        `import { test } from "@playwright/test";

test("saves a session", async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: "seen", value: "1", url: baseURL! }]);
  await page.context().storageState({ path: "e2e/.auth.json" });
});
`,
      );
      await writeFile(
        join(SAAS_DIR, "e2e/home.spec.ts"),
        `import { expect, test } from "@playwright/test";
import { listEmails, waitForHydration } from "alepha/testing/playwright";

test("serves the app, hydrated, with the saved session", async ({ page }) => {
  await page.goto("/");
  await waitForHydration(page);
  expect((await page.context().cookies()).map((it) => it.name)).toContain("seen");
  expect(await listEmails("nobody@example.com")).toEqual([]);
});
`,
      );

      try {
        const result = await run(`"${SAAS_CLI}" e2e`, SAAS_DIR, 300_000);
        const output = result.stdout + result.stderr;
        expect(output).toContain("2 passed");
        expect(result.exitCode).toBe(0);

        // `alepha test` leaves them alone, and the project typechecks with them.
        const test = await run(`"${SAAS_CLI}" test`, SAAS_DIR);
        expect(test.stdout + test.stderr).not.toContain("home.spec.ts");
        expect(test.exitCode).toBe(0);
        const types = await run(`"${SAAS_CLI}" typecheck`, SAAS_DIR);
        expect([types.exitCode, types.stdout]).toEqual([
          0,
          expect.not.stringContaining("error"),
        ]);
      } finally {
        await rm(join(SAAS_DIR, "e2e"), { recursive: true, force: true });
        for (const [file, content] of [
          [envFile, env],
          [configFile, config],
        ] as const) {
          if (content === null) {
            await rm(file, { force: true });
          } else {
            await writeFile(file, content);
          }
        }
      }
    }, 700_000);

    /**
     * `migrations create` hands the entities to drizzle-kit in a process of
     * its own, and that process used to import the server entry with plain
     * Node and `tsx`. Anything only Vite understands in the server's import
     * graph (here an `?raw` asset, the way an icon set is usually inlined)
     * then failed with `Unknown file extension ".svg"`, while
     * `migrations check`, which loads the app through Vite, stayed green.
     * Init's own migration only warns when it fails, so it proves nothing
     * here: the committed baseline has to be what `create` reads back as
     * unchanged.
     */
    it("creates migrations when the server graph imports an ?raw asset", async () => {
      const webIndex = join(SAAS_DIR, "src/web/index.ts");
      const original = await readFile(webIndex, "utf-8");
      await writeFile(
        join(SAAS_DIR, "src/web/icon.svg"),
        '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n',
      );
      await writeFile(
        webIndex,
        `import iconRaw from "./icon.svg?raw";\n\nexport const icon: string = iconRaw;\n\n${original}`,
      );

      try {
        expect(existsSync(join(SAAS_DIR, "migrations"))).toBe(true);

        const result = await run(
          `"${SAAS_CLI}" db migrations create`,
          SAAS_DIR,
          300_000,
        );

        if (result.exitCode !== 0) {
          console.log("SAAS MIGRATIONS OUTPUT:", result.stdout.slice(-3000));
          console.log("SAAS MIGRATIONS STDERR:", result.stderr.slice(-3000));
        }

        expect(result.exitCode).toBe(0);
        expect(result.stdout).toContain("No schema changes");
      } finally {
        await writeFile(webIndex, original);
        await rm(join(SAAS_DIR, "src/web/icon.svg"), { force: true });
      }
    });
  });

  describe("help and usage", () => {
    it("prints help for the root, a command and a nested subcommand", async () => {
      const root = await run(`"${CLI}" --help`, PROJECT_DIR);
      expect(root.exitCode).toBe(0);
      expect(root.stdout).toContain("Commands:");

      const command = await run(`"${CLI}" build --help`, PROJECT_DIR);
      expect(command.exitCode).toBe(0);
      expect(command.stdout).toContain("Usage:");

      const nested = await run(`"${CLI}" db migrations --help`, PROJECT_DIR);
      expect(nested.exitCode).toBe(0);
      expect(nested.stdout).toContain("Usage:");
    });

    it("reports a bad flag as usage, not as a crash", async () => {
      const result = await run(`"${CLI}" build --nope`, PROJECT_DIR);
      const output = result.stdout + result.stderr;

      expect(result.exitCode).toBe(1);
      // The reason is a log line, so it is on stderr; the help that follows it
      // is output, so it is on stdout. Neither leaks into the other stream.
      expect(result.stderr).toContain("Unknown flag: --nope");
      expect(result.stdout).not.toContain("Unknown flag");
      expect(result.stdout).toContain("Usage:");
      // A typo must not print a stack trace through CliProvider internals, nor
      // claim the app "failed to start".
      expect(output).not.toContain("failed to start");
      expect(output).not.toMatch(/^\s+at /m);
    });

    it("reports an unknown command as usage, not as a crash", async () => {
      const result = await run(`"${CLI}" nosuchcommand`, PROJECT_DIR);
      const output = result.stdout + result.stderr;

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("Unknown command");
      expect(result.stdout).not.toContain("Unknown command");
      expect(result.stdout).toContain("Commands:");
      expect(output).not.toMatch(/^\s+at /m);
    });
  });

  describe("dev server", () => {
    it("serves the app", async () => {
      const port = await freePort();
      const devServer = startProcess(`"${CLI}" dev`, PROJECT_DIR, {
        SERVER_PORT: String(port),
      });

      try {
        await devServer.waitForOutput(
          /ready in|Server listening|localhost/i,
          60_000,
        );
        await new Promise((r) => setTimeout(r, 1000));

        const response = await fetchWithRetry(
          `http://localhost:${port}`,
          120,
          500,
        );
        expect(response.status).toBe(200);
      } catch (error) {
        throw new AlephaError(
          `${error instanceof Error ? error.message : String(error)}\n${devServer.stdout()}\n${devServer.stderr()}`,
        );
      } finally {
        await devServer.kill();
      }
    });

    it("answers 500 while broken, and recovers", async () => {
      const mainServerPath = join(PROJECT_DIR, "src/main.server.ts");
      const originalContent = await readFile(mainServerPath, "utf-8");

      const port = await freePort();
      const devServer = startProcess(`"${CLI}" dev`, PROJECT_DIR, {
        SERVER_PORT: String(port),
      });

      try {
        await devServer.waitForOutput(
          /ready in|Server listening|localhost/i,
          60_000,
        );
        await new Promise((r) => setTimeout(r, 1000));

        const initialResponse = await fetchWithRetry(
          `http://localhost:${port}`,
        );
        expect(initialResponse.status).toBe(200);

        await writeFile(
          mainServerPath,
          `${originalContent}\n\nconst broken = {`,
          "utf-8",
        );
        await new Promise((r) => setTimeout(r, isWindows ? 6000 : 4000));

        // Specifically 500, not merely ">= 400". It used to fall through to
        // Vite and come back 404, which reads as "your route is wrong" when the
        // truth is "your app does not compile".
        const errorResponse = await fetch(
          `http://localhost:${port}/api/hello`,
          {
            headers: { accept: "application/json" },
          },
        );
        expect(errorResponse.status).toBe(500);

        // A browser still gets a 200 shell so Vite's error overlay can attach.
        const htmlResponse = await fetch(`http://localhost:${port}/`, {
          headers: { accept: "text/html" },
        });
        expect(htmlResponse.status).toBe(200);

        await writeFile(mainServerPath, originalContent, "utf-8");
        await new Promise((r) => setTimeout(r, isWindows ? 8000 : 3000));

        const recoveryResponse = await fetchWithRetry(
          `http://localhost:${port}`,
          20,
          500,
        );
        expect(recoveryResponse.status).toBe(200);
      } finally {
        await writeFile(mainServerPath, originalContent, "utf-8");
        await devServer.kill();
      }
    });

    // Tailwind scans the whole root, server code included, and makes each file
    // it reads a dependency of the stylesheet: once the CSS had been served, an
    // edited controller was taken for a browser file and never reloaded.
    it("serves an edited controller once the browser has loaded the CSS", async () => {
      const controllerPath = join(
        PROJECT_DIR,
        "src/api/controllers/HelloController.ts",
      );
      const browserPath = join(PROJECT_DIR, "src/main.browser.ts");
      const controller = await readFile(controllerPath, "utf-8");
      const browser = await readFile(browserPath, "utf-8");
      const greeting = /(appName: ")/;
      expect(controller).toMatch(greeting);

      const port = await freePort();
      const url = `http://localhost:${port}`;
      const devServer = startProcess(`"${CLI}" dev`, PROJECT_DIR, {
        SERVER_PORT: String(port),
      });
      const output = () => devServer.stdout() + devServer.stderr();
      const reloads = () => output().split("Reloading...").length - 1;
      const hello = async () => (await fetch(`${url}/api/hello`)).text();
      const edit = async (mark: string) => {
        await writeFile(
          controllerPath,
          controller.replace(greeting, `$1${mark} `),
          "utf-8",
        );
        await expect
          .poll(hello, { timeout: 20_000, interval: 250 })
          .toContain(mark);
      };

      try {
        await devServer.waitForOutput(
          /ready in|Server listening|localhost/i,
          60_000,
        );
        expect((await fetchWithRetry(url, 120)).status).toBe(200);
        await edit("EDIT1");

        const css = await fetch(`${url}/src/main.css`, {
          headers: { accept: "text/css" },
        });
        expect(css.status).toBe(200);
        expect((await fetch(`${url}/src/main.browser.ts`)).status).toBe(200);

        await edit("EDIT2");
        await edit("EDIT3");

        // A file the server never imports is Vite's to update: the app stays.
        const before = reloads();
        expect(before).toBeGreaterThanOrEqual(3);
        await writeFile(browserPath, `${browser}\n// edited\n`, "utf-8");
        await devServer.waitForOutput(/main\.browser\.ts/, 20_000);
        await new Promise((r) => setTimeout(r, 1000));
        expect(reloads()).toBe(before);
      } catch (error) {
        throw new AlephaError(
          `${error instanceof Error ? error.message : String(error)}\n${output()}`,
        );
      } finally {
        await writeFile(controllerPath, controller, "utf-8");
        await writeFile(browserPath, browser, "utf-8");
        await devServer.kill();
      }
    });
  });

  describe("mcp", () => {
    it("finds the dev app over stdio, and keeps it selected across a reload", async () => {
      // The registry of this suite alone, so a dev server of another
      // worktree on this machine is never listed. Under the system's temp
      // directory, not WORK_DIR: a Unix socket path is capped at 103 bytes on
      // darwin, and a worktree's path alone can pass it.
      const runDir = await mkdtemp(join(tmpdir(), "amcp-"));
      const env = { ALEPHA_INSPECT: "1", ALEPHA_RUN_DIR: runDir };
      const mainServerPath = join(PROJECT_DIR, "src/main.server.ts");
      const originalContent = await readFile(mainServerPath, "utf-8");

      const port = await freePort();
      const devServer = startProcess(`"${CLI}" dev`, PROJECT_DIR, {
        ...env,
        SERVER_PORT: String(port),
      });
      const mcp = startMcp(`"${CLI}" mcp`, PROJECT_DIR, env);

      const runIdOf = (listing: string) =>
        /\* \S+ - live - .* - run (\w+) -/.exec(listing)?.[1];
      const listedRun = async (other?: string) => {
        for (let i = 0; i < 120; i++) {
          const listing = await mcp.tool("apps_list");
          const runId = runIdOf(listing);
          if (runId && runId !== other) return { listing, runId };
          await new Promise((r) => setTimeout(r, 500));
        }
        throw new Error(`No live app listed\n${mcp.stderr()}`);
      };

      try {
        const init = await mcp.request("initialize", {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "e2e", version: "1.0.0" },
        });
        expect(init.result.serverInfo.name).toBe("alepha");
        expect(init.result.instructions).toContain("apps_list");

        const tools = await mcp.request("tools/list");
        const names = tools.result.tools.map((t: { name: string }) => t.name);
        expect(names).toEqual(
          expect.arrayContaining(["apps_list", "app_select"]),
        );

        // Before the app is up: an answer naming the fix, not an error.
        const early = await mcp.request("tools/call", {
          name: "apps_list",
          arguments: {},
        });
        expect(early.error).toBeUndefined();

        await devServer.waitForOutput(
          /ready in|Server listening|localhost/i,
          60_000,
        );
        const first = await listedRun();
        expect(first.listing).toContain(`cwd ${PROJECT_DIR}`);
        expect(first.listing).toMatch(/Selected: e2e-consumer/);

        // A reload writes the entry again under a new run id.
        await writeFile(
          mainServerPath,
          `${originalContent}\n// reload ${Date.now()}\n`,
          "utf-8",
        );
        const second = await listedRun(first.runId);
        expect(second.runId).not.toBe(first.runId);
        expect(second.listing).toMatch(/Selected: e2e-consumer/);

        expect(mcp.noise()).toEqual([]);
      } catch (error) {
        throw new AlephaError(
          `${error instanceof Error ? error.message : String(error)}\n${devServer.stdout()}\n${devServer.stderr()}\n${mcp.stderr()}`,
        );
      } finally {
        await writeFile(mainServerPath, originalContent, "utf-8");
        mcp.kill();
        await devServer.kill();
        await rm(runDir, { recursive: true, force: true });
      }
    });
  });

  describe("test, build and run", () => {
    it("runs the scaffolded test suite", async () => {
      const result = await run(`"${CLI}" test`, PROJECT_DIR);

      if (result.exitCode !== 0) {
        console.log("TEST OUTPUT:", result.stdout.slice(-1000));
        console.log("TEST STDERR:", result.stderr);
      }

      expect(result.exitCode).toBe(0);
    });

    it("forwards a positional arg as a filename filter", async () => {
      const otherSpec = join(PROJECT_DIR, "test/other.spec.ts");
      // A deliberately failing spec  -  its exit code is the filter probe.
      await writeFile(
        otherSpec,
        'import { expect, test } from "vitest";\n\ntest("fails on purpose", () => {\n  expect(true).toBe(false);\n});\n',
      );

      try {
        // Filter to the failing spec → it runs → non-zero exit.
        const onFailing = await run(`"${CLI}" test other`, PROJECT_DIR);
        expect(onFailing.exitCode).not.toBe(0);

        // Filter to the passing spec → the failing one is excluded → exit 0.
        // If positional args were ignored, the whole suite (including the
        // failing spec) would run and this would be non-zero.
        const onPassing = await run(`"${CLI}" test dummy`, PROJECT_DIR);
        expect(onPassing.exitCode).toBe(0);
      } finally {
        await rm(otherSpec, { force: true });
      }
    });

    it("builds, and the build actually boots", async () => {
      // Whatever `alepha dev` left in Vite's dependency cache (nothing, if it
      // was killed before its first commit). The build must leave it exactly
      // as found: the Vite server it loads the app through used to commit an
      // EMPTY pre-bundle over it, and a dev server running on the same app
      // then answered `504 Outdated Optimize Dep` for every dependency the
      // browser had not loaded yet, until restarted.
      const depsMetadata = join(
        PROJECT_DIR,
        "node_modules/.vite/deps/_metadata.json",
      );
      const readDepsCache = async () =>
        existsSync(depsMetadata) ? await readFile(depsMetadata, "utf-8") : null;
      const depsCacheBefore = await readDepsCache();

      const result = await run(`"${CLI}" build`, PROJECT_DIR);

      if (result.exitCode !== 0) {
        console.log("BUILD OUTPUT:", result.stdout.slice(-2000));
        console.log("BUILD STDERR:", result.stderr);
      }

      expect(result.exitCode).toBe(0);
      // The node slice's entry wrapper. There is no `index.js` any more: a
      // build produces one entry per runtime it was linked for, and the
      // manifest is what says which is which.
      expect(existsSync(join(PROJECT_DIR, "dist/index.node.js"))).toBe(true);
      expect(await readDepsCache()).toBe(depsCacheBefore);

      // A build that compiles but cannot serve a request is not a build. Sets
      // APP_SECRET as a deploy would: an app that signs anything refuses to
      // start in production without one, which `.env.example` documents.
      const port = await freePort();
      // `node dist` rather than the slice by name, so this also proves
      // `dist/package.json`'s generated `main` points at the primary slice.
      const server = startProcess("node dist", PROJECT_DIR, {
        SERVER_PORT: String(port),
        NODE_ENV: "production",
        APP_SECRET: "e2e-only-not-a-real-secret-0123456789abcdef",
      });

      try {
        const response = await fetchWithRetry(
          `http://localhost:${port}/api/hello`,
          30,
          500,
        ).catch((error) => {
          // A build that never answers: what it said is the diagnosis.
          console.log("SERVER STDOUT:", server.stdout().slice(-3000));
          console.log("SERVER STDERR:", server.stderr().slice(-3000));
          throw error;
        });
        expect(response.status).toBe(200);

        const page = await fetchWithRetry(`http://localhost:${port}/`, 30, 500);
        expect(page.status).toBe(200);
      } finally {
        await server.kill();
      }
    });

    /**
     * `--compile` must produce ONE file that serves the whole app, its client
     * assets included. So the binary is copied into a directory that holds
     * nothing else: every asset it serves has to come from inside it.
     *
     * The bytes cannot be compared with the file before compiling, because
     * the build deletes `public/` and every build bakes its own date into the
     * client bundle. What proves the embedding instead: the page's own entry
     * script is served as JavaScript, and its brotli sibling, a second
     * embedded file, decodes to exactly the same bytes.
     */
    it("compiles to one binary that serves its assets from an empty directory", async () => {
      // ⚠️ Two commands. `--compile` left `alepha build` for `alepha compile`,
      // its own command reading `./dist`, which is what let `--target` be
      // retired: a build option that constrained other build options is gone.
      const built = await run(`"${CLI}" build --runtime=bun`, PROJECT_DIR);
      if (built.exitCode !== 0) {
        console.log("BUILD OUTPUT:", built.stdout.slice(-2000));
        console.log("BUILD STDERR:", built.stderr);
      }
      expect(built.exitCode).toBe(0);

      const result = await run(`"${CLI}" compile --output e2e`, PROJECT_DIR);

      if (result.exitCode !== 0) {
        console.log("COMPILE OUTPUT:", result.stdout.slice(-2000));
        console.log("COMPILE STDERR:", result.stderr);
      }

      expect(result.exitCode).toBe(0);
      // Bun appends `.exe` for a Windows target (#Q3729).
      const binary = join(PROJECT_DIR, isWindows ? "dist/e2e.exe" : "dist/e2e");
      expect(existsSync(binary)).toBe(true);
      expect(existsSync(join(PROJECT_DIR, "dist/manifest.json"))).toBe(true);
      // Every slice's wrapper is gone, not just the compiled one: the binary
      // carries the bundle, and an `index.node.js` left beside it is something
      // an operator could plausibly run instead of the binary they were given.
      expect(existsSync(join(PROJECT_DIR, "dist/index.bun.js"))).toBe(false);
      expect(existsSync(join(PROJECT_DIR, "dist/index.node.js"))).toBe(false);
      expect(existsSync(join(PROJECT_DIR, "dist/public"))).toBe(false);

      const alone = join(WORK_DIR, "compiled");
      await rm(alone, { recursive: true, force: true });
      await mkdir(alone, { recursive: true });
      // The copy keeps the `.exe` on Windows, and `cmd.exe` (what
      // `shell: true` spawns there) takes neither a `./` path nor a file
      // whose extension is not in PATHEXT (#Q3857).
      const name = isWindows ? "e2e.exe" : "e2e";
      await copyFile(binary, join(alone, name));
      await chmod(join(alone, name), 0o755);

      const port = await freePort();
      const base = `http://127.0.0.1:${port}`;
      const server = startProcess(
        isWindows ? `.\\${name}` : `./${name}`,
        alone,
        {
          SERVER_PORT: String(port),
          SERVER_HOST: "127.0.0.1",
          NODE_ENV: "production",
          APP_SECRET: "e2e-only-not-a-real-secret-0123456789abcdef",
        },
      );

      try {
        const page = await fetchWithRetry(`${base}/`, 30, 500).catch(
          (error: unknown) => {
            // A binary that never answers says why on its own output.
            console.log("BINARY STDOUT:", server.stdout().slice(-2000));
            console.log("BINARY STDERR:", server.stderr().slice(-2000));
            throw error;
          },
        );
        expect(page.status).toBe(200);
        const entry = (await page.text()).match(
          /<script[^>]*src="(\/[^"]+\.js)"/,
        )?.[1];
        expect(entry).toBeDefined();

        const plain = await fetch(`${base}${entry}`, {
          headers: { "accept-encoding": "identity" },
        });
        expect(plain.status).toBe(200);
        expect(plain.headers.get("content-type")).toContain("javascript");
        // `dist/public/_headers` is embedded like every other public file,
        // and the binary applies it: a content-hashed chunk is immutable.
        expect(plain.headers.get("cache-control")).toBe(
          "public, max-age=31536000, immutable",
        );
        const plainBody = await plain.text();
        expect(plainBody.length).toBeGreaterThan(1000);

        const brotli = await fetch(`${base}${entry}`, {
          headers: { "accept-encoding": "br" },
        });
        expect(brotli.headers.get("content-encoding")).toBe("br");
        expect(await brotli.text()).toBe(plainBody);

        const missing = await fetch(`${base}/not-embedded.js`);
        expect(missing.status).toBe(404);

        // Configuration, never a file: embedded, applied, and not served.
        const headersFile = await fetch(`${base}/_headers`);
        expect(headersFile.status).toBe(404);
      } finally {
        await server.kill();
      }

      expect(await readdir(alone)).toEqual([name]);
    });
  });
});
