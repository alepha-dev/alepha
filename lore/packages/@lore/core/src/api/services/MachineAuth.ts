import { $hook, $inject, Alepha, AlephaError } from "alepha";
import { ServerLinksProvider } from "alepha/server/links";

import type { Machine } from "../entities/machines.ts";
import { MachineTokenService } from "./MachineTokenService.ts";

/**
 * Who is calling the machine API, and who may see it.
 *
 * The machine actions are kept out of `/api/_links` for every caller but a
 * machine: a link audience owns every action under `/machines/`, and admits
 * a request carrying a valid machine bearer or an unexpired enrolment token.
 * A browser, an API key or an anonymous caller never learns their names.
 *
 * A route naming the machine (`/machines/:machineId/...`) is a member's, not
 * the machine's: the machine API never names one, its bearer does. Those
 * stay out of the audience, so a member's `/api/_links` lists them and the
 * CLI can resolve `lore machine jobs` (#Q5113).
 */
export class MachineAuth {
  public static readonly AUDIENCE = "machines";

  public readonly tokens = $inject(MachineTokenService);
  protected readonly alepha = $inject(Alepha);
  protected readonly links = $inject(ServerLinksProvider);
  protected readonly bound = new WeakMap<object, Machine>();

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.links.registerAudience({
        name: MachineAuth.AUDIENCE,
        owns: (link) => MachineAuth.ownsPath(link.path),
        admits: async (authorization) => {
          const secret = this.tokens.bearer(authorization);
          return !!(
            (await this.tokens.verify(secret)) ??
            (await this.tokens.verifyEnrolment(secret))
          );
        },
      });
    },
  });

  /**
   * Whether a link path is the machine API's: under `/machines/`, and not a
   * member's route naming the machine.
   */
  public static ownsPath(path: string): boolean {
    return (
      path.startsWith("/machines/") && !path.startsWith("/machines/:machineId/")
    );
  }

  bind(request: object, machine: Machine): void {
    this.bound.set(request, machine);
  }

  /**
   * The machine `$machineAuth()` admitted for the current request.
   */
  current(): Machine {
    const request = this.alepha.store.get("alepha.http.request");
    const machine = request ? this.bound.get(request) : undefined;
    if (!machine) {
      throw new AlephaError(
        "No machine on this request: is $machineAuth() missing?",
      );
    }
    return machine;
  }
}
