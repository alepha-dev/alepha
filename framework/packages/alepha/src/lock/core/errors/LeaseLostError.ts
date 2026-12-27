import { $error, z } from "alepha";

/**
 * A lease that ended before its holder released it: the key expired, or
 * another owner holds it. It is the `reason` of the lease's aborted signal.
 */
export const LeaseLostError = $error({
  name: "LEASE_LOST",
  schema: z.object({ lock: z.text() }),
  message: (data) => `The lease on '${data.lock}' was lost before its release`,
});

export type LeaseLostError = InstanceType<typeof LeaseLostError>;
