import { $inject, z } from "alepha";
import { $command } from "alepha/command";

import { ControlClient } from "../control/ControlClient.ts";
import { BayOutput } from "../core/BayOutput.ts";
import { BayPaths } from "../core/BayPaths.ts";
import { appKeyArg, userFlag } from "../helpers/flags.ts";

/** `bay apps storage ...` subcommand. */
export class AppsStorageCommand {
  protected static readonly REQUEST_TIMEOUT_MS = 30 * 60_000;

  protected readonly paths = $inject(BayPaths);
  protected readonly control = $inject(ControlClient);
  protected readonly out = $inject(BayOutput);

  public readonly storageMigrate = $command({
    name: "migrate",
    description:
      "Move an app's uploads from its storage/ folder to the storage bucket (apps:storage), then switch it over",
    args: appKeyArg(),
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      dryRun: z.boolean().describe("Count what would move").optional(),
    }),
    handler: async ({ args, flags }) => {
      const r = await this.control.request<Record<string, any>>(
        this.paths.controlSocket(flags.user),
        "POST",
        "/v1/apps/storage/migrate",
        { key: args, dryRun: flags.dryRun },
        AppsStorageCommand.REQUEST_TIMEOUT_MS,
      );
      if (r.dryRun) {
        this.out.line(
          `${r.files} file(s), ${r.bytes} bytes would move to ${r.to}`,
        );
        return;
      }
      this.out.line(`${r.files} file(s), ${r.bytes} bytes moved to ${r.to}`);
      this.out.line(r.kept);
    },
  });

  public readonly storage = $command({
    name: "storage",
    description: "An app's uploads",
    children: [this.storageMigrate],
    handler: () => {},
  });
}
