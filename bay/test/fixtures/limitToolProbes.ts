import type { Alepha } from "alepha";

import type { ProcessRunner } from "../../src/runners/ProcessRunner.ts";
import { ToolProbes } from "../../src/runners/ToolProbes.ts";

/**
 * Keeps a spec's Bay off the host it runs on: its tool probes find the
 * spec's fake `claude` and git, and no other CLI the host happens to have,
 * each of which can take seconds to answer on a busy one (#Q6051). The fake
 * `claude` says it is signed in, so its quota is not read either: that would
 * ask the usage endpoint with this host's own Claude login.
 */
export const limitToolProbes = (alepha: Alepha): void => {
  const probes = alepha.inject(ToolProbes) as unknown as {
    runner: ProcessRunner;
    claudeCredentials: () => Promise<string | undefined>;
    fetcher: () => Promise<Response>;
  };
  const runner = probes.runner;
  // Its own view of the runner: the jobs keep the whole PATH.
  probes.runner = Object.create(runner, {
    lookPath: {
      value: (home: string, name: string) => {
        if (name !== "claude" && name !== "git") {
          throw new Error(`${name} is left out of this spec`);
        }
        return runner.lookPath(home, name);
      },
    },
  });
  probes.claudeCredentials = async () => undefined;
  probes.fetcher = async () => {
    throw new Error("no network in this spec");
  };
};
