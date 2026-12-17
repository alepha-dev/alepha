import { $inject, z } from "alepha";
import { $command } from "alepha/command";

import { ControlClient } from "../control/ControlClient.ts";
import { BayOutput } from "../core/BayOutput.ts";
import { BayPaths } from "../core/BayPaths.ts";
import { appKeyArg, userFlag } from "../helpers/flags.ts";

/** `bay apps backup ...` and `bay apps restore ...` subcommands. */
export class AppsBackupCommand {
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
      AppsBackupCommand.REQUEST_TIMEOUT_MS,
    );
  }

  public readonly backup = $command({
    name: "backup",
    description:
      "An app's backups: their state and policy; --now takes one, --list and --plan show them, --policy sets the operator layer",
    args: appKeyArg(),
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      json: z.boolean().optional(),
      now: z.boolean().describe("Take a backup now").optional(),
      tag: z
        .text({ description: "Tag the backup taken (kept past retention)" })
        .optional(),
      list: z.boolean().describe("Every backup in the target").optional(),
      plan: z
        .boolean()
        .describe("What retention keeps and deletes now, and why")
        .optional(),
      verify: z
        .boolean()
        .describe("Restore-test the newest backup, installing nothing")
        .optional(),
      policy: z
        .text({
          description:
            "The operator policy, as JSON (- for stdin), or `clear` to remove it",
        })
        .optional(),
    }),
    handler: async ({ args, flags }) => {
      const body = { key: args };
      const show = (value: unknown, text: () => void) =>
        flags.json ? this.out.json(value) : text();
      if (flags.policy !== undefined) {
        const raw =
          flags.policy === "-" ? await Bun.stdin.text() : flags.policy;
        const policy = raw.trim() === "clear" ? null : JSON.parse(raw);
        const line = await this.call<string>(
          flags.user,
          "POST",
          "/v1/apps/backup/policy",
          { ...body, policy },
        );
        this.out.line(line);
        return;
      }
      if (flags.now) {
        const r = await this.call<{
          key: string;
          files: string[];
          rawBytes: number;
          storedBytes: number;
          pruned: string[];
          pruneSuspended?: string;
        }>(flags.user, "POST", "/v1/apps/backup", { ...body, tag: flags.tag });
        show(r, () => {
          this.out.line(`backed up ${r.files.join(", ")} to ${r.key}`);
          this.out.line(
            `${r.rawBytes} bytes, ${r.storedBytes} stored; ${r.pruned.length} pruned`,
          );
          if (r.pruneSuspended)
            this.out.line(`pruning paused: ${r.pruneSuspended}`);
        });
        return;
      }
      if (flags.list) {
        const list = await this.call<
          Array<{ key: string; at: string; storedBytes: number; tag?: string }>
        >(flags.user, "POST", "/v1/apps/backup/list", body);
        show(list, () => {
          if (!list.length) this.out.line("no backups");
          for (const b of list)
            this.out.line(
              `${b.at}  ${String(b.storedBytes).padStart(12)}  ${b.tag ?? ""}`.trimEnd(),
            );
        });
        return;
      }
      if (flags.plan) {
        const plan = await this.call<{
          policy: string;
          prunes: boolean;
          backups: Array<{ at: string; keep: boolean; reasons: string[] }>;
        }>(flags.user, "POST", "/v1/apps/backup/plan", body);
        show(plan, () => {
          this.out.line(plan.policy);
          for (const b of plan.backups)
            this.out.line(
              `${b.keep ? "keep  " : "delete"} ${b.at}  ${b.reasons.join(", ")}`,
            );
        });
        return;
      }
      if (flags.verify) {
        const r = await this.call<{ key: string }>(
          flags.user,
          "POST",
          "/v1/apps/backup/verify",
          body,
        );
        this.out.line(`restore test passed on ${r.key}`);
        return;
      }
      const st = await this.call<Record<string, any>>(
        flags.user,
        "POST",
        "/v1/apps/backup/status",
        body,
      );
      show(st, () => {
        this.out.line(`app       ${st.app}`);
        this.out.line(
          `target    ${st.target.label ?? "-"} (${st.target.status})`,
        );
        this.out.line(`policy    ${st.policy}`);
        this.out.line(
          `last      ${st.last ? `${st.last.at} ${st.last.key}` : "never"}`,
        );
        if (st.last?.anomalies?.length)
          this.out.line(`anomalies ${st.last.anomalies.join("; ")}`);
        if (st.failure)
          this.out.line(
            `failing   ${st.failure.consecutive}x since ${st.failure.at}: ${st.failure.error}`,
          );
        if (st.restorePending)
          this.out.line(
            `HELD      restore pending since ${st.restorePending.since}: ${st.restorePending.reason}`,
          );
        if (st.catalog)
          this.out.line(
            `stored    ${st.catalog.count} backup(s), ${st.catalog.totalBytes} bytes`,
          );
        for (const n of st.notBackedUp) this.out.line(`not kept  ${n}`);
      });
    },
  });

  public readonly restore = $command({
    name: "restore",
    description:
      "Put a backup back in place of an app's databases (the newest, or --at/--key); --dry-run checks it and changes nothing",
    args: appKeyArg(),
    flags: z.object({
      user: userFlag("The user-mode Bay, even as root"),
      json: z.boolean().optional(),
      dryRun: z.boolean().describe("Download and check it only").optional(),
      at: z
        .text({ description: "The newest backup at or before this time (ISO)" })
        .optional(),
      key: z.text({ description: "This backup, by key or folder" }).optional(),
      withKey: z
        .boolean()
        .describe(
          "Bring the backup's APP_SECRET too: every current session is signed out",
        )
        .optional(),
      reason: z.text({ description: "Why, for the record" }).optional(),
      dismiss: z
        .boolean()
        .describe(
          "Keep the database a pending restore was waiting on: backups and pruning resume",
        )
        .optional(),
    }),
    handler: async ({ args, flags }) => {
      const r = await this.call<Record<string, any>>(
        flags.user,
        "POST",
        "/v1/apps/restore",
        {
          key: args,
          dryRun: flags.dryRun,
          at: flags.at,
          backup: flags.key,
          withKey: flags.withKey,
          reason: flags.reason,
          dismiss: flags.dismiss,
        },
      );
      if (flags.json) {
        this.out.json(r);
        return;
      }
      if (flags.dismiss) {
        this.out.line(
          r.dismissed
            ? `${args} keeps its database; backups and pruning resume`
            : `${args} had no restore pending`,
        );
        return;
      }
      if (r.dryRun) {
        this.out.line(
          `${r.key} checks out (taken ${r.createdAt}); nothing was changed`,
        );
        for (const f of r.files)
          this.out.line(`  ${f.path}: ${f.integrity}, ${f.tables} tables`);
        this.out.line(`  APP_SECRET: ${r.appSecret}`);
        return;
      }
      this.out.line(`restored ${r.files.join(", ")} from ${r.key}`);
      if (r.preRestoreKey)
        this.out.line(
          `the database it replaced is backed up as ${r.preRestoreKey}`,
        );
      if (r.untouched?.length)
        this.out.line(`left as they were: ${r.untouched.join(", ")}`);
      this.out.line(
        `APP_SECRET: ${r.appSecret}${r.note ? ` (${r.note})` : ""}`,
      );
      if (r.warning) this.out.line(`warning: ${r.warning}`);
    },
  });
}
