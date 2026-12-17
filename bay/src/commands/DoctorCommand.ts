import { $inject, AlephaError, z } from "alepha";
import { $command } from "alepha/command";

import { BayDoctor, doctorLine } from "../core/BayDoctor.ts";
import { BayOutput } from "../core/BayOutput.ts";
import { userFlag } from "../helpers/flags.ts";

export class DoctorCommand {
  protected readonly doctor = $inject(BayDoctor);
  protected readonly out = $inject(BayOutput);

  public readonly run = $command({
    name: "doctor",
    description:
      "Check this machine: Bun, platform, service, config and every module",
    flags: z.object({
      json: z.boolean().describe("Answer as JSON").optional(),
      user: userFlag("Check the user-mode Bay"),
    }),
    handler: async ({ flags }) => {
      const report = await this.doctor.run({ user: flags.user });
      if (flags.json) {
        this.out.json(report);
      } else {
        for (const check of report.checks) {
          this.out.line(doctorLine(check));
        }
      }
      if (!report.ok) {
        throw new AlephaError("bay doctor found a failure");
      }
    },
  });
}
