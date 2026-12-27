import { $repository } from "alepha/orm";

import { hostCommands } from "../entities/hostCommands.ts";
import { hosts } from "../entities/hosts.ts";

/**
 * Keeps the Go Bay's retired tables declared until the next baseline
 * compaction (#E207, #Q4968).
 *
 * Both tables were emptied and nothing reads them. `hosts` cannot be
 * dropped: the dormant `host_id` columns of `app_instances`, `stacks` and
 * `stack_environments` still reference it, and SQLite cannot remove a column
 * with a foreign key without rebuilding its table, which would wipe that
 * table's cascading children. `host_commands` stays beside it (#E207's
 * review). Registering their entities here, and nowhere else, keeps them in
 * the migration snapshot, so no migration drops one by accident and the
 * safety spec still guards them.
 *
 * ⚠️ Never read through these repositories.
 */
export class RetiredHostTable {
  protected readonly hosts = $repository(hosts);
  protected readonly hostCommands = $repository(hostCommands);
}
