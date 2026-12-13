import { $inject, z } from "alepha";
import { $command } from "alepha/command";

import { BayInfo } from "../core/BayInfo.ts";
import { BayOutput } from "../core/BayOutput.ts";

export class VersionCommand {
  protected readonly info = $inject(BayInfo);
  protected readonly out = $inject(BayOutput);

  public readonly version = $command({
    name: "version",
    description: "Print Bay's version, the Bun it runs on, and the platform",
    flags: z.object({
      json: z.boolean().describe("Answer as JSON").optional(),
    }),
    handler: ({ flags }) => {
      if (flags.json) {
        this.out.json(this.info.toJSON());
        return;
      }
      this.out.line(
        `bay ${this.info.version} (bun ${this.info.bunVersion}, ${this.info.platform}-${this.info.arch})`,
      );
    },
  });
}
