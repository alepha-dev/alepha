import { AlephaError, createMiddleware, type Middleware } from "alepha";
import { ServerBasicAuth, UnauthorizedError } from "alepha/server";

import { InvalidCredentialsError } from "../errors/InvalidCredentialsError.ts";
import { withAuthorizedContext } from "../helpers/authorizedContext.ts";

export interface BasicAuthOptions {
  username: string;
  /**
   * Must not be empty: see {@link $basicAuth}.
   */
  password: string;
}

/**
 * Middleware that enforces HTTP Basic Authentication on the request.
 *
 * Works with request context only (HTTP). Reads the `Authorization: Basic`
 * header, or `x-site-gate: <username>:<password>` for a script whose
 * `Authorization` carries something else, compares both halves in constant
 * time, and throws 401 if they do not match. A credential that matched is
 * removed from the request headers, so the handler and the app's own
 * authentication never see it.
 *
 * The check itself is `ServerBasicAuth` (`alepha/server`), shared with the
 * site gate that `SITE_GATE_USERNAME` / `SITE_GATE_PASSWORD` turn on.
 *
 * ```typescript
 * class DevToolsController {
 *   dashboard = $action({
 *     method: "GET",
 *     path: "/dashboard",
 *     use: [$basicAuth({ username: "admin", password: "secret" })],
 *     handler: async () => { ... },
 *   });
 * }
 * ```
 *
 * **An empty password is refused when the middleware is declared**, with an
 * `AlephaError`. It would admit anyone who sends the username with no
 * password, and the usual way to get one is an unset variable read as
 * `password: this.env.SECRET ?? ""`: the gate then fails open, silently,
 * exactly when its configuration is missing. Refusing at declaration makes
 * that app fail to start instead.
 */
export function $basicAuth(options: BasicAuthOptions): Middleware {
  if (!options.password) {
    throw new AlephaError(
      "$basicAuth needs a non-empty password: an empty one admits anyone who " +
        "sends the username with no password. If it comes from an environment " +
        "variable, that variable is unset or empty.",
    );
  }
  return createMiddleware({
    name: "$basicAuth",
    options: options as unknown as Record<string, unknown>,
    handler: ({ alepha, next }) => {
      return async (...args: any[]) => {
        const request = alepha.store.get("alepha.http.request");

        if (!request?.headers) {
          throw new UnauthorizedError("Authentication required");
        }

        const basic = alepha.inject(ServerBasicAuth);
        const outcome = basic.verify(request.headers, options);

        if (outcome === "missing") {
          basic.challenge(request.reply);
          throw new UnauthorizedError("Authentication required");
        }
        if (outcome === "invalid") {
          basic.challenge(request.reply);
          throw new InvalidCredentialsError();
        }

        return withAuthorizedContext(alepha, () => next(...args));
      };
    },
  });
}
