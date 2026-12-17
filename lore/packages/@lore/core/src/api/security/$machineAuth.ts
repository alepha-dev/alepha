import { $context, createMiddleware, type Middleware } from "alepha";
import { withAuthorizedContext } from "alepha/security";
import { UnauthorizedError } from "alepha/server";

import { MachineAuth } from "../services/MachineAuth.ts";

/**
 * Admits a machine's own bearer, and nothing else: no session, no API key,
 * no enrolment token (only `machineEnrol` takes that, by itself). The
 * machine is then `MachineAuth.current()` for the rest of the request.
 */
export const $machineAuth = (): Middleware => {
  const { alepha } = $context();
  return createMiddleware({
    name: "$machineAuth",
    options: {},
    handler: ({ next }) => {
      return async (...args: any[]) => {
        const auth = alepha.inject(MachineAuth);
        const request = alepha.store.get("alepha.http.request");
        const machine = await auth.tokens.verify(
          auth.tokens.bearer(request?.headers?.authorization),
        );
        if (!request || !machine) {
          throw new UnauthorizedError("Invalid machine token");
        }
        auth.bind(request, machine);
        return withAuthorizedContext(alepha, () => next(...args));
      };
    },
  });
};
