import { describe, expect, it } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";

import { DockerClient } from "../src/apps/DockerClient.ts";
import { ConfigStore } from "../src/config/ConfigStore.ts";
import { AlephaBay } from "../src/index.ts";
import { ProcessRunner } from "../src/runners/ProcessRunner.ts";
import { RunnersDoctorChecks } from "../src/runners/RunnersDoctorChecks.ts";

/**
 * `runners:docker` (#Q6702): the groups a root Bay gives a job. The real
 * switch of user, against a real socket, is in runners-root.spec.ts.
 */
const setup = async (
  docker: boolean | undefined,
  host: { groups: string; dockerGroup?: number },
) => {
  const dir = await mkdtemp(join(tmpdir(), "bay-docker-"));
  const socket = join(dir, "docker.sock");
  await writeFile(
    join(dir, "setpriv"),
    `#!/bin/sh\necho "$@" > ${dir}/flags\nwhile [ "$1" != -- ]; do shift; done; shift; exec "$@"\n`,
    { mode: 0o755 },
  );
  await writeFile(
    join(dir, "config.json"),
    JSON.stringify({ runners: { enabled: true, user: "agent", docker } }),
  );
  class RootRunner extends ProcessRunner {
    public override selfUid = 0;
    protected override setpriv() {
      return join(dir, "setpriv");
    }
    public override async capture(name: string, args: string[]) {
      const answers: Record<string, string | undefined> = {
        "id -u": "1234",
        "id -g": "1234",
        "id -G": host.groups,
        "getent passwd": "agent:x:1234:1234::/home/agent:/bin/sh",
        "getent group":
          host.dockerGroup === undefined
            ? undefined
            : `docker:x:${host.dockerGroup}:ubuntu`,
      };
      const stdout = answers[`${name} ${args[0]}`];
      return { stdout: stdout ?? "", stderr: "", code: stdout ? 0 : 2 };
    }
  }
  class NoDocker extends DockerClient {
    constructor() {
      super(socket);
    }
  }
  const alepha = Alepha.create()
    .with({ provide: ProcessRunner, use: RootRunner })
    .with({ provide: DockerClient, use: NoDocker })
    .with(AlephaBay);
  await alepha.inject(ConfigStore).load(join(dir, "config.json"));
  const runner = alepha.inject(ProcessRunner);
  return {
    runner,
    socket,
    flags: async () => {
      const user = await runner.jobsUser();
      await runner.run(user, "/bin/sh", ["-c", ":"], { cwd: dir, env: {} });
      return (await readFile(join(dir, "flags"), "utf8")).split(" -- ")[0];
    },
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
};

describe("runners:docker", () => {
  it("adds the docker group to a job's groups when on, once", async () => {
    for (const groups of ["1234 44", "1234 44 109"]) {
      const ctx = await setup(true, { groups, dockerGroup: 109 });
      try {
        expect(await ctx.flags()).toBe(
          "--reuid=1234 --regid=1234 --groups=1234,44,109",
        );
      } finally {
        await ctx.cleanup();
      }
    }
  });

  it("takes the docker group away when off, the default", async () => {
    for (const docker of [false, undefined]) {
      const ctx = await setup(docker, {
        groups: "1234 109 44",
        dockerGroup: 109,
      });
      try {
        expect(await ctx.flags()).toBe(
          "--reuid=1234 --regid=1234 --groups=1234,44",
        );
      } finally {
        await ctx.cleanup();
      }
    }
  });

  it("keeps the user's own groups on a host with no docker group", async () => {
    const ctx = await setup(true, { groups: "1234 44" });
    try {
      expect(await ctx.flags()).toBe(
        "--reuid=1234 --regid=1234 --groups=1234,44",
      );
      expect(
        await ctx.runner.reachesDocker(await ctx.runner.jobsUser()),
      ).toBeUndefined();
    } finally {
      await ctx.cleanup();
    }
  });

  it("clears the groups when the docker group was the only one", async () => {
    const ctx = await setup(false, { groups: "109", dockerGroup: 109 });
    try {
      expect(await ctx.flags()).toBe(
        "--reuid=1234 --regid=1234 --clear-groups",
      );
    } finally {
      await ctx.cleanup();
    }
  });

  it("tells a job where Docker is when the socket is not the default one, only when on", async () => {
    for (const docker of [true, false]) {
      const ctx = await setup(docker, { groups: "1234", dockerGroup: 109 });
      try {
        const env = ctx.runner.env(await ctx.runner.jobsUser());
        expect(env.DOCKER_HOST).toBe(
          docker ? `unix://${ctx.socket}` : (undefined as unknown as string),
        );
      } finally {
        await ctx.cleanup();
      }
    }
  });
});

describe("runners.docker in bay doctor", () => {
  const root = { name: "bay-agent", asSelf: false };
  const self = { name: "nico", asSelf: true };
  const verdict = RunnersDoctorChecks.dockerVerdict;

  it("is ok when what a job reaches is what the setting says", () => {
    expect(verdict(false, root, false).status).toBe("ok");
    expect(verdict(false, root, undefined).status).toBe("ok");
    const on = verdict(true, root, true);
    expect(on.status).toBe("ok");
    expect(on.detail).toContain("become root");
  });

  it("warns when a Bay running as a user differs from the setting", () => {
    expect(verdict(false, self, true)).toEqual(
      expect.objectContaining({
        status: "warn",
        detail: expect.stringContaining("runners:docker is off"),
      }),
    );
    expect(verdict(true, self, false)).toEqual(
      expect.objectContaining({
        status: "warn",
        detail: expect.stringContaining("add it to the docker group"),
      }),
    );
  });

  it("warns when it is on and the machine has no Docker", () => {
    expect(verdict(true, root, undefined)).toEqual({
      status: "warn",
      detail: "runners:docker is on, but this machine has no Docker socket",
    });
  });
});
