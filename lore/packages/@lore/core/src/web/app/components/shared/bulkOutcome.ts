import type { ClientRequestOptions } from "alepha/server";

/**
 * What a bulk call answers: the ids the server took, and the ones it
 * refused with the reason it gave. Nine deleted and one refused is not a
 * success, and this is the shape that keeps a caller from saying it is.
 *
 * The id type is a parameter because not every row is keyed by an integer:
 * an artifact's id is a uuid.
 */
export interface BulkOutcome<Id extends number | string = number> {
  done: Id[];
  failed: Array<{ id: Id; error: unknown }>;
}

/**
 * What each call of a bulk action is made with: the rule that catches an
 * N+1 counts calls before they are batched, so without this a selection of
 * seven reports one. Only these calls are excused, never what follows them.
 */
const BULK_CALL_OPTIONS: Pick<ClientRequestOptions, "rules"> = {
  rules: {
    "ui.repeated-action": {
      enabled: false,
      reason:
        "one call per selected row of a bulk action, sent together as one batch",
    },
  },
};

/**
 * Run one call per id, all at once, and sort the outcomes.
 *
 * ⚠️ `call` passes the `options` it is given to its action, or a selection of
 * more than six rows reports `ui.repeated-action`.
 *
 * Concurrent calls go out as one `POST /api/_batch`, so a selection of
 * twenty costs one round trip; `allSettled` is what keeps one refusal from
 * hiding the nineteen that landed.
 *
 * Lives here rather than inside `useQuestMutations` because the Epics list
 * needs the same thing (feedback #2086), and a second copy is how two lists
 * start disagreeing about what a half-failed bulk looks like. Pure, and no
 * hook: it takes the call it should make.
 */
export const settleBulk = async <Id extends number | string = number>(
  ids: Id[],
  call: (
    id: Id,
    options: Pick<ClientRequestOptions, "rules">,
  ) => Promise<unknown>,
): Promise<BulkOutcome<Id>> => {
  const results = await Promise.allSettled(
    ids.map((id) => call(id, BULK_CALL_OPTIONS)),
  );
  const outcome: BulkOutcome<Id> = { done: [], failed: [] };
  results.forEach((result, index) => {
    const id = ids[index];
    if (result.status === "fulfilled") {
      outcome.done.push(id);
    } else {
      outcome.failed.push({ id, error: result.reason });
    }
  });
  return outcome;
};
