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
 * On Node and Bun the address the check approved is pinned on the request
 * ({@link check}, `GitLabTransport`, #Q5222): the request connects to it
 * rather than resolving the name again, so a name that answers a public
 * address to the check and a private one a moment later (DNS rebinding)
 * never reaches the private one.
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
    return (await this.check(url)).refusal;
  }

  /**
   * {@link refusal}, with the addresses the check approved when it resolved
   * the name (#Q5222): the ones the request may connect to. None when the
   * host is written as an address, when private addresses are allowed, or
   * when this runtime cannot resolve (workerd); `unresolved` when the
   * lookup failed.
   */
  public async check(url: string): Promise<GitLabAddressCheck> {
    if ((await this.network.get())?.allowPrivateAddresses === true) return {};
    let host: string;
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      return { refusal: "The GitLab address is not a valid URL" };
    }
    if (this.rules.isLocalName(host) || this.rules.isPrivateAddress(host)) {
      return { refusal: this.message(host, "is") };
    }
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.startsWith("[")) return {};
    let addresses: string[] | undefined;
    try {
      addresses = await this.resolver.resolve(host);
    } catch {
      return { unresolved: true };
    }
    if (!addresses) return {};
    if (addresses.length === 0) return { unresolved: true };
    if (addresses.some((it) => this.rules.isPrivateAddress(it))) {
      return { refusal: this.message(host, "resolves to") };
    }
    return { addresses };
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

/**
 * What {@link GitLabAddressPolicy.check} found.
 */
export interface GitLabAddressCheck {
  refusal?: string;
  /**
   * The resolved addresses the check approved, to connect to: every one
   * the name answered, all public.
   */
  addresses?: string[];
  /**
   * The name did not resolve.
   */
  unresolved?: boolean;
}
