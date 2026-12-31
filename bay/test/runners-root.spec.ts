import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";

import { DockerClient } from "../src/apps/DockerClient.ts";
import { ConfigStore } from "../src/config/ConfigStore.ts";
import type { JobSpec } from "../src/helpers/jobSpec.ts";
import { AlephaBay } from "../src/index.ts";
import { AgentRunner } from "../src/runners/AgentRunner.ts";
import { JobInput } from "../src/runners/JobInput.ts";
import { JobLog } from "../src/runners/JobLog.ts";
import { JobTemps } from "../src/runners/JobTemps.ts";
import { ProcessRunner } from "../src/runners/ProcessRunner.ts";

/**
 * Bay as root on Linux: jobs run as a dedicated user, never as root, and a
 * cancel reaches what the agent started. Runs where it can (a Linux
 * container as root: `docker run --rm -v "$PWD":/repo -w /repo/bay
 * oven/bun bun test test/runners-root.spec.ts`), and skips elsewhere.
 */
const asRoot = process.platform === "linux" && process.getuid?.() === 0;
const USER = "bay-agent-test";

const FAKE = `#!/bin/sh
if [ "$1" = "auth" ]; then echo '{"loggedIn":true}'; exit 0; fi
echo "{\\"type\\":\\"system\\",\\"uid\\":$(id -u),\\"pwd\\":\\"$(pwd)\\"}"
while IFS= read -r line; do
  case "$line" in *sleep-forever*) sh -c 'sleep 300' & wait ;; esac
  echo '{"type":"result","is_error":false,"result":"ok"}'
done
`;

setDefaultTimeout(30_000);

/** The error a promise rejects with, or a failure when it resolves. */
const failure = async (promise: Promise<unknown>): Promise<Error> => {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("it did not fail");
};

describe.skipIf(!asRoot)("runners as root", () => {
  async function setup() {
    const dir = await mkdtemp(join(tmpdir(), "bay-root-"));
    await chmod(dir, 0o755);
    const bin = join(dir, "bin");
    await mkdir(bin);
    await writeFile(join(bin, "claude"), FAKE);
    await chmod(join(bin, "claude"), 0o755);
    try {
      execFileSync("id", [USER], { stdio: "ignore" });
    } catch {
      execFileSync("useradd", ["--create-home", "--", USER]);
    }
    await writeFile(
      join(dir, "config.json"),
      JSON.stringify({
        runners: { enabled: true, user: USER, path: `${bin}:/usr/bin:/bin` },
      }),
    );
    const alepha = Alepha.create().with(AlephaBay);
    await alepha.inject(ConfigStore).load(join(dir, "config.json"));
    return { dir, alepha };
  }

  const spec = (prompt: string) =>
    ({
      kind: "agent",
      agent: "claude",
      project: "acme",
      workspace: "w1",
      key: "k".repeat(24),
      prompt,
      timeoutSeconds: 60,
    }) as JobSpec;

  it("refuses root as the jobs user, and a root Bay with none", async () => {
    const ctx = await setup();
    try {
      const config = join(ctx.dir, "config.json");
      expect(
        (
          await failure(
            ctx.alepha.inject(ConfigStore).set(config, "runners:user", "root"),
          )
        ).message,
      ).toMatch(/never runs as root/);
      expect(() =>
        ProcessRunner.checkJobsUser(
          { name: "toor", uid: 0, gid: 0, home: "/root", asSelf: false },
          0,
        ),
      ).toThrow(/never run as root/);
      expect(
        (
          await failure(
            ctx.alepha.inject(ConfigStore).del(config, "runners:user"),
          )
        ).message,
      ).toMatch(/need an unprivileged user/);
    } finally {
      await rm(ctx.dir, { recursive: true, force: true });
    }
  });

  it("gives the job its temp folder as its own /tmp, and the host sees none of it (#Q6209)", async () => {
    const ctx = await setup();
    const left = `/tmp/bay-literal-${process.pid}`;
    try {
      const runner = ctx.alepha.inject(ProcessRunner);
      // The agents' stand-in sits in the host's /tmp here: nothing needs it.
      await ctx.alepha
        .inject(ConfigStore)
        .set(join(ctx.dir, "config.json"), "runners:path", "/usr/bin:/bin");
      const user = await runner.jobsUser();
      const temps = ctx.alepha.inject(JobTemps);
      temps.setup(ctx.dir);
      const temp = await temps.create(
        user,
        "0193a9c2-6c55-7000-8000-0000000000c3",
      );
      expect(temp.overTmp).toBe(true);
      const out = await runner.run(
        user,
        "/bin/sh",
        [
          "-c",
          `id -u; echo hello > ${left}; cat "$TMPDIR/$(basename ${left})"`,
        ],
        { cwd: user.home, env: runner.env(user), temp },
      );
      expect(out.stdout).toBe(`${user.uid}\nhello\n`);
      expect(await Bun.file(left).exists()).toBe(false);
      expect(await readdir(temp.dir)).toHaveLength(1);
      await temps.remove(user, temp);
      expect(existsSync(temp.dir)).toBe(false);
    } finally {
      await rm(left, { force: true });
      await rm(ctx.dir, { recursive: true, force: true });
    }
  });

  it("opens the Docker socket to a job with runners:docker, and closes it without, whatever the user's groups say (#Q6702)", async () => {
    const ctx = await setup();
    const group = "bay-docker-test";
    const socket = join(ctx.dir, "docker.sock");
    const server = Bun.listen({ unix: socket, socket: { data() {} } });
    try {
      execFileSync("groupadd", ["--force", group]);
      execFileSync("chgrp", [group, socket]);
      await chmod(socket, 0o660);
      class TestDocker extends DockerClient {
        constructor() {
          super(socket);
        }
      }
      const alepha = Alepha.create()
        .with({ provide: DockerClient, use: TestDocker })
        .with(AlephaBay);
      const file = join(ctx.dir, "config.json");
      const config = alepha.inject(ConfigStore);
      await config.load(file);
      const runner = alepha.inject(ProcessRunner);
      const reaches = async () => runner.reachesDocker(await runner.jobsUser());

      expect(await reaches()).toBe(false);
      await config.set(file, "runners:docker", true);
      await config.load(file);
      expect(await reaches()).toBe(true);

      execFileSync("usermod", ["--append", "--groups", group, USER]);
      expect(await reaches()).toBe(true);
      await config.set(file, "runners:docker", false);
      await config.load(file);
      expect(await reaches()).toBe(false);
    } finally {
      server.stop(true);
      execFileSync("groupdel", [group]);
      await rm(ctx.dir, { recursive: true, force: true });
    }
  });

  it("runs the agent as the jobs user in a workspace it owns, and kills its group on cancel", async () => {
    const ctx = await setup();
    try {
      const runner = ctx.alepha.inject(ProcessRunner);
      const user = await runner.jobsUser();
      const agents = ctx.alepha.inject(AgentRunner);
      const log = new JobLog(
        "0193a9c2-6c55-7000-8000-0000000000c1",
        join(ctx.dir, "log"),
      );
      const done = await agents.run({
        id: "0193a9c2-6c55-7000-8000-0000000000c1",
        spec: spec("hello"),
        log,
        input: new JobInput(),
        signal: new AbortController().signal,
        dataDir: ctx.dir,
      });
      expect(done.exitCode).toBe(0);
      expect(done.result).toBe("ok");
      const first = (await Bun.file(log.path("stdout")).text()).split("\n")[0]!;
      expect(JSON.parse(first).uid).toBe(user.uid);
      const workspace = join(user.home, "bay-jobs", "acme", "w1");
      expect((await stat(workspace)).uid).toBe(user.uid);

      const controller = new AbortController();
      const running = agents.run({
        id: "0193a9c2-6c55-7000-8000-0000000000c2",
        spec: spec("sleep-forever"),
        log: new JobLog(
          "0193a9c2-6c55-7000-8000-0000000000c2",
          join(ctx.dir, "log2"),
        ),
        input: new JobInput(),
        signal: controller.signal,
        dataDir: ctx.dir,
      });
      const until = Date.now() + 10_000;
      while (
        !execFileSync("ps", ["-eo", "user:32,args"])
          .toString()
          .includes("sleep 300")
      ) {
        if (Date.now() > until) throw new Error("the agent never slept");
        await Bun.sleep(50);
      }
      expect(execFileSync("ps", ["-eo", "user:32,args"]).toString()).toMatch(
        new RegExp(`${USER}\\s+sleep 300`),
      );
      controller.abort("cancel");
      await running;
      await Bun.sleep(200);
      expect(execFileSync("ps", ["-eo", "args"]).toString()).not.toContain(
        "sleep 300",
      );
    } finally {
      await rm(ctx.dir, { recursive: true, force: true });
    }
  });
});
