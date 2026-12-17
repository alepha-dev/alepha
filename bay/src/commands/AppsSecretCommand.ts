import { readFileSync } from "node:fs";

import { $inject, z } from "alepha";
import { $command } from "alepha/command";

import { ControlClient } from "../control/ControlClient.ts";
import { BayOutput } from "../core/BayOutput.ts";
import { BayPaths } from "../core/BayPaths.ts";
import { appKeyArg, userFlag } from "../helpers/flags.ts";

/** `bay apps secret ...` subcommand. */
export class AppsSecretCommand {
  protected static readonly REQUEST_TIMEOUT_MS = 30 * 60_000;

  protected readonly paths = $inject(BayPaths);
  protected readonly control = $inject(ControlClient);
  protected readonly out = $inject(BayOutput);

  public readonly secretReplace = $command({
    name: "replace",
    description:
      "Give an app a new APP_SECRET: every session and signed link it issued stops working",
    args: appKeyArg(),
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      valueFile: z
        .text({
          description: "Read the key from this file instead of minting one",
        })
        .optional(),
    }),
    handler: async ({ args, flags }) => {
      await this.control.request(
        this.paths.controlSocket(flags.user),
        "POST",
        "/v1/apps/secret/replace",
        {
          key: args,
          value: flags.valueFile
            ? readFileSync(flags.valueFile, "utf8").trim()
            : undefined,
        },
        AppsSecretCommand.REQUEST_TIMEOUT_MS,
      );
      this.out.line(`${args} runs on a new APP_SECRET`);
    },
  });

  public readonly secret = $command({
    name: "secret",
    description: "An app's APP_SECRET",
    children: [this.secretReplace],
    handler: () => {},
  });
}
