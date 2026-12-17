import { $inject, z } from "alepha";
import { $command } from "alepha/command";

import { ControlClient } from "../control/ControlClient.ts";
import { BayOutput } from "../core/BayOutput.ts";
import { BayPaths } from "../core/BayPaths.ts";
import { userFlag } from "../helpers/flags.ts";

/** `bay runtimes ...`: the runtime images apps run on. */
export class AppsRuntimesCommand {
  protected static readonly REQUEST_TIMEOUT_MS = 30 * 60_000;

  protected readonly paths = $inject(BayPaths);
  protected readonly control = $inject(ControlClient);
  protected readonly out = $inject(BayOutput);

  protected call<T>(
    user: boolean | undefined,
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<T> {
    return this.control.request<T>(
      this.paths.controlSocket(user),
      method,
      path,
      body,
      AppsRuntimesCommand.REQUEST_TIMEOUT_MS,
    );
  }

  public readonly runtimesList = $command({
    name: "list",
    description:
      "The runtime images apps run on, and the digest each is pinned to",
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      json: z.boolean().optional(),
    }),
    handler: async ({ flags }) => {
      const { runtimes } = await this.call<{
        runtimes: Array<{
          runtime: string;
          major: string;
          ref: string;
          locked: boolean;
        }>;
      }>(flags.user, "GET", "/v1/runtimes");
      if (flags.json) {
        this.out.json(runtimes);
        return;
      }
      for (const r of runtimes)
        this.out.line(
          `${`${r.runtime} ${r.major}`.padEnd(10)} ${r.ref}${r.locked ? " (pulled)" : ""}`,
        );
    },
  });

  public readonly runtimesPull = $command({
    name: "pull",
    description:
      "Resolve each runtime tag to its newest digest; apps take it at their next restart",
    flags: z.object({ user: userFlag("The user-mode Bay, even as root") }),
    handler: async ({ flags }) => {
      const { pulled } = await this.call<{
        pulled: Array<{ tag: string; ref: string }>;
      }>(flags.user, "POST", "/v1/runtimes/pull");
      for (const p of pulled) this.out.line(`${p.tag.padEnd(20)} ${p.ref}`);
    },
  });

  public readonly runtimes = $command({
    name: "runtimes",
    description: "The runtime images apps run on",
    children: [this.runtimesList, this.runtimesPull],
    handler: () => {},
  });
}
