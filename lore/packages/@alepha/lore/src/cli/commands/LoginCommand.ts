import { $inject, z } from "alepha";
import { $command } from "alepha/command";
import { HttpClient, isHttpError } from "alepha/server";

import { LoreClientService } from "../services/LoreClientService.ts";
import { LoreDeviceLogin } from "../services/LoreDeviceLogin.ts";
import { LoreGitCredentials } from "../services/LoreGitCredentials.ts";

/**
 * `lore login [url]`, `lore logout [url]` and `lore whoami`: the OAuth 2.0
 * device flow (RFC 8628), so a laptop can talk to Lore without pasting a
 * token into a shell.
 *
 * `lore login <url>` names an instance and makes it current (#Q4777), for
 * every later command that `LORE_URL` and `lore.json` leave
 * unnamed; with none, `https://lore.alepha.app`. `whoami` says which one a command run
 * here would reach, why, and as whom.
 *
 * The flow itself is {@link LoreDeviceLogin}, shared with the platform
 * adapter's `login()`: this command is its name in the `lore` binary.
 *
 * ## The server half already existed
 *
 * `alepha/api/oauth` implements `POST /oauth/device_authorization` and the
 * `urn:ietf:params:oauth:grant-type:device_code` grant, with tests. Lore is
 * already an authorization server that can do this; nothing was added there.
 *
 * ## ⚠️ This is NOT the CI path, and the difference is load-bearing
 *
 * There is no human in CI to approve a code, so a runner that fell into this
 * flow would poll until it timed out - a job that hangs for fifteen minutes
 * and then fails for a reason its log does not explain. Two things prevent it,
 * and neither is a convention:
 *
 * - `LoreClientService.authorization` never STARTS a flow. A missing
 *   credential is an error naming both fixes, not a login prompt.
 * - `login` refuses to run in CI outright. It is only reachable by someone
 *   typing it, and in CI nobody is typing.
 *
 * ## ⚠️ NOT re-exported from `index.ts`
 *
 * Same rule as the other commands: it is registered as a service and reached
 * through `LoreCommand`, never named in a published signature.
 */
export class LoginCommand {
  protected readonly device = $inject(LoreDeviceLogin);
  protected readonly client = $inject(LoreClientService);
  protected readonly credentials = $inject(LoreGitCredentials);
  protected readonly http = $inject(HttpClient);

  public readonly login = $command({
    name: "login",
    description:
      "Sign in to a Lore instance from this machine, and make it the one a bare lore command talks to",
    args: z
      .text({
        title: "url",
        description:
          "The instance, e.g. https://lore.example.com. Without it, the one LORE_URL, lore.json or the last login names, else https://lore.alepha.app.",
      })
      .optional(),
    handler: async ({ args }) => {
      await this.device.login({ url: args });
      // So `git clone` and `git push` on this host need no token by hand
      // (#Q3934, #Q5377): the helper answers with this login, refreshed.
      await this.credentials.install(args ?? this.client.hostname());
    },
  });

  public readonly logout = $command({
    name: "logout",
    description: "Forget this machine's login for a Lore instance",
    args: z
      .text({
        title: "url",
        description: "The instance. Without it, the current one.",
      })
      .optional(),
    handler: async ({ args }) => {
      await this.device.logout({ url: args });
    },
  });

  /**
   * Which instance and project a command run here is about, what named them,
   * and as whom (#Q4777).
   */
  public readonly whoami = $command({
    name: "whoami",
    description:
      "Print the Lore instance and project a command run here is about, and the account",
    handler: async ({ print }) => {
      const found = this.client.instance();
      const url = this.client.hostname();
      print(`Instance: ${url} (from ${found.from})`);
      const project = this.client.projectSource();
      if (project) {
        print(`Project:  ${project.project} (from ${project.from})`);
      }

      let authorization: string;
      try {
        authorization = await this.client.authorization();
      } catch {
        print(
          `Account:  not signed in. Run \`lore login ${url}\`, or set LORE_API_KEY.`,
        );
        return;
      }
      try {
        const res = await this.http.fetch(`${url}/api/users/me`, {
          headers: { authorization },
        });
        const me = (res.data ?? {}) as {
          email?: string | null;
          username?: string | null;
          name?: string | null;
        };
        print(`Account:  ${me.email ?? me.username ?? me.name ?? "signed in"}`);
      } catch (error) {
        if (
          isHttpError(error) &&
          (error.status === 401 || error.status === 403)
        ) {
          print(
            `Account:  refused (${error.status}). Run \`lore login ${url}\` again.`,
          );
          return;
        }
        throw error;
      }
    },
  });
}
