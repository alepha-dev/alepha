import { $inject, z } from "alepha";
import { $parameter } from "alepha/api/parameters";
import {
  WebhookAddressResolver,
  WebhookDestinationPolicy,
} from "alepha/api/webhooks";
import { BadRequestError } from "alepha/server";

/**
 * Where Lore's server may send a GitLab account's requests (#Q5180).
 *
 * A GitLab account names its instance's address, and the server calls it:
 * to verify the account, list and connect repositories, write webhooks, read
 * merge requests. Left open, a member who may add accounts could aim those
 * calls at the host's own network (`https://127.0.0.1`, a cloud metadata
 * address, a private service). So an address whose host is a loopback,
 * private (RFC 1918, IPv6 unique-local), link-local or local name is
 * refused, written as such or resolved to one: when the account is created
 * and before every request, so a DNS change after creation does not get
 * through.
 *
 * A self-hosted Lore whose GitLab sits on its private network turns
 * `allowPrivateAddresses` on in Admin > Parameters (`lore.gitlab.network`).
 * Off by default, and off on the public instance.
 *
 * The address rules are the framework's webhook destination rules. On
 * workerd there is no resolver, and the literal rules are the whole check.
 * Nothing is pinned: `fetch` resolves the name again, so a resolver that
 * answers differently between the check and the request is not stopped.
 */
export class GitLabAddressPolicy {
  protected readonly rules = $inject(WebhookDestinationPolicy);
  protected readonly resolver = $inject(WebhookAddressResolver);

  public readonly network = $parameter({
    name: "lore.gitlab.network",
    description:
      "Whether GitLab accounts may name a loopback, private or link-local address: on for a self-hosted Lore whose GitLab is on its private network.",
    schema: z.object({
      allowPrivateAddresses: z.boolean(),
    }),
    default: {
      allowPrivateAddresses: false,
    },
  });

  /**
   * Why Lore will not call `url`'s host, or undefined when it may. A failed
   * lookup is not a refusal: the request that follows fails on its own.
   */
  public async refusal(url: string): Promise<string | undefined> {
    if ((await this.network.get())?.allowPrivateAddresses === true) return;
    let host: string;
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      return "The GitLab address is not a valid URL";
    }
    if (this.rules.isLocalName(host) || this.rules.isPrivateAddress(host)) {
      return this.message(host, "is");
    }
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.startsWith("[")) return;
    const addresses = await this.resolver.resolve(host).catch(() => undefined);
    if (addresses?.some((it) => this.rules.isPrivateAddress(it))) {
      return this.message(host, "resolves to");
    }
  }

  /**
   * {@link refusal} as a 400, for the account's creation and every request.
   */
  public async assert(url: string): Promise<void> {
    const refusal = await this.refusal(url);
    if (refusal) throw new BadRequestError(refusal);
  }

  protected message(host: string, verb: "is" | "resolves to"): string {
    return `GitLab at ${host} ${verb} a loopback, private or link-local address, which this Lore does not call (lore.gitlab.network in Admin > Parameters allows it)`;
  }
}
