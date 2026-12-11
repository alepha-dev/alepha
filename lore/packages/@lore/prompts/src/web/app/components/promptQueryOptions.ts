import type { DurationLike } from "alepha/datetime";

/**
 * How long a project's prompt list (full or titles) stays fresh in the query
 * cache across page navigations (#Q4964). Every prompt mutation invalidates
 * `["project-prompts", projectId]` (matching both the full list and the
 * `titles` sub-key by prefix) or updates both entries in place.
 */
export const PROMPT_LIST_STALE_TIME: DurationLike = [5, "minutes"];

/**
 * How long a project's ready Agent hosts list stays fresh across page
 * navigations (#Q4964). Host switches invalidate `["prompt-hosts"]`.
 */
export const PROMPT_HOSTS_STALE_TIME: DurationLike = [1, "minute"];
