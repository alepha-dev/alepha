import { AbortedError, type Alepha } from "alepha";

/**
 * Run `write` for a client that leaves the instant a row of `table` is saved
 * (#Q6942): every read after that, under its signal, is refused. The write's
 * own answer may then be a read nobody waits for, so its failure is swallowed.
 *
 * Answers whether the client left, for a spec to assert it did: a `write` that
 * never reached the table would prove nothing.
 */
export const leavingOnceSaved = async (
  alepha: Alepha,
  table: string,
  write: () => Promise<unknown>,
): Promise<boolean> => {
  const client = new AbortController();
  const leave = (event: { tableName: string }) => {
    if (event.tableName === table) {
      client.abort(new AbortedError("Client disconnected"));
    }
  };
  const offs = [
    alepha.events.on("repository:create:after", leave),
    alepha.events.on("repository:update:after", leave),
  ];
  await alepha.context.run(() =>
    alepha.context.withSignal(client.signal, () =>
      write().catch(() => undefined),
    ),
  );
  for (const off of offs) off();
  return client.signal.aborted;
};
