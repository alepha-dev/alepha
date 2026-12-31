/**
 * What an agent's own local session log says each model call cost (#E212):
 * Bay reads a Claude job's transcript with it. Reads text, answers numbers: no file access, nothing sent.
 *
 * ```ts
 * import { SessionUsageReader } from "@alepha/lore/usage";
 *
 * const reader = new SessionUsageReader();
 * const records = reader.read("claude", transcript);
 * const perModel = reader.sum(reader.window(records, { since }));
 * ```
 *
 * @module
 */
export {
  type SessionUsageAgent,
  SessionUsageReader,
  type SessionUsageRecord,
  type SessionUsageTotal,
} from "./SessionUsageReader.ts";
