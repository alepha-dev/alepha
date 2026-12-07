import { z } from "alepha";

import { DbError } from "./DbError.ts";

/**
 * A statement binding more parameters than the driver accepts.
 *
 * A 500: the code that built the statement is at fault (an `inArray` over a
 * list that grows with the data), never the caller's input. Error reporters
 * drop 4xx as refusals, so a 400 here hid the bug from every errors inbox.
 */
export const DbTooManyParametersError = DbError.extend({
  name: "DB_TOO_MANY_PARAMETERS",
  default: { status: 500, retryable: false },
  schema: z.object({ retryable: z.boolean() }),
  message:
    "Statement binds more parameters than the driver accepts. Split the " +
    "list (an `inArray` binds one parameter per value) into chunks.",
});

export type DbTooManyParametersError = InstanceType<
  typeof DbTooManyParametersError
>;
