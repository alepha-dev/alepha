import { type Infer, z } from "alepha";

/*
  The backup policy an app declares for one Bay environment, sent with each
  deploy as `bay apps deploy --backup-policy <json>`.

  It mirrors the app layer of Bay's backup policy (`backupPolicySchema` in
  Bay's `src/backups/policy.ts`) field for field, so the JSON is sent as-is
  and Bay applies all of it: a field Bay does not run is not offered here.
  Bay is the authority: it treats this layer as untrusted input and refuses
  the deploy with the reason when a value is out of bounds. The checks here
  only catch the shape early, before a pack.

  Objects are strict because Bay's decoder refuses unknown fields: a typo
  (`retension`) must fail here, not be silently dropped and then missed.

  What an app can NOT choose is deliberate: the bucket and its credentials
  are the host's (`bay set apps:backup...`), and what is backed up is always
  the SQLite databases under the app's `data/`.
*/

const count = (max: number) => z.integer().min(0).max(max).optional();

export const bayBackupScheduleSchema = z
  .object({
    /**
     * Interval between two backups, e.g. `"6h"`, `"1d"` (at least 5m).
     */
    every: z.text().optional(),
    /**
     * Five-field cron expression, in the host's local time.
     */
    cron: z.text().optional(),
  })
  .strict()
  .refine((it) => it.every === undefined || it.cron === undefined, {
    message: "every and cron are alternatives; set only one",
  });

export const bayBackupRetentionSchema = z
  .object({
    /**
     * The newest N backups (1 to 365).
     */
    keep: z.integer().min(1).max(365).optional(),
    /**
     * The newest backup of each of the last N hours that have one.
     */
    hourly: count(365),
    /**
     * … of each of the last N days.
     */
    daily: count(365),
    /**
     * … of each of the last N ISO weeks.
     */
    weekly: count(365),
    /**
     * … of each of the last N months.
     */
    monthly: count(365),
    /**
     * … of each of the last N years.
     */
    yearly: count(365),
    /**
     * Removes backups older than this whatever else keeps them (`"180d"`, at
     * least a day).
     */
    maxAge: z.text().optional(),
    /**
     * How many pre-deploy backups are kept, apart from the rules above.
     */
    keepPreDeploy: count(365),
    /**
     * Keeps backups given a name (`bay backup --tag`) out of pruning.
     */
    keepTagged: z.boolean().optional(),
    /**
     * IANA timezone (`"Europe/Paris"`) the hours, days and weeks of the
     * rules above are counted in. Default UTC.
     */
    timezone: z.text().optional(),
  })
  .strict();

export const bayBackupOptionsSchema = z
  .object({
    /**
     * Turns scheduled backups on or off for this app.
     */
    enabled: z.boolean().optional(),
    /**
     * When backups are taken: `every` or `cron`.
     */
    schedule: bayBackupScheduleSchema.optional(),
    /**
     * Takes a backup (tagged pre-deploy) before each deploy of an instance
     * that already has data, so a release whose migrations go wrong has its
     * starting point saved.
     */
    onDeploy: z.boolean().optional(),
    /**
     * Which backups survive pruning; a backup is kept when any rule keeps it.
     */
    retention: bayBackupRetentionSchema.optional(),
    /**
     * The restore test: how often the newest backup is downloaded and
     * checked as a restore would check it (`"7d"`, at least `"1h"`, or
     * `"off"`).
     */
    verify: z.text().optional(),
  })
  .strict();

export type BayBackupOptions = Infer<typeof bayBackupOptionsSchema>;
