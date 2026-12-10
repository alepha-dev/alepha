import { $inject } from "alepha";

import {
  CloudflareProbeService,
  type CloudflareProbeResponse,
} from "./CloudflareProbeService.ts";

/**
 * A Cloudflare API call that did not do what was asked, with Cloudflare's
 * own answer. Shown on the host, never swallowed (#Q4859); never carries the
 * token, which the calls take as an argument and nothing here keeps.
 */
// alepha-allow no-error-class: server-side only, `HostFrontDoorService.refused` turns it into a BadRequestError before any answer leaves
export class CloudflareApiError extends Error {
  public readonly what: string;
  public readonly answer: CloudflareProbeResponse;

  constructor(what: string, answer: CloudflareProbeResponse) {
    super(
      answer.status === 0
        ? `${what}: Cloudflare could not be reached`
        : `${what}: Cloudflare answered ${answer.status}${
            answer.errors.length ? ` (error ${answer.errors.join(", ")})` : ""
          }`,
    );
    this.name = "CloudflareApiError";
    this.what = what;
    this.answer = answer;
  }
}

/**
 * One ingress rule: a hostname and the service it is forwarded to.
 */
export interface TunnelIngressRule {
  hostname: string;
  service: string;
  /**
   * The Host header the origin receives, when it is not `hostname`: the
   * adopt probe (#Q4873) reaches an app through a throwaway name.
   */
  httpHostHeader?: string;
}

/**
 * A DNS record, as much of it as the front door reads and restores.
 */
export interface CloudflareDnsRecord {
  id: string;
  type: string;
  name: string;
  content: string;
  proxied?: boolean;
  ttl?: number;
  comment?: string | null;
}

/**
 * A Worker custom domain binding.
 */
export interface CloudflareWorkerDomain {
  id: string;
  hostname: string;
  service: string;
  environment?: string;
  zone_id?: string;
}

/**
 * The Cloudflare calls the front door makes (#E200): tunnels, their
 * configuration and connections, DNS records, Worker custom domains and
 * notification policies. Every one takes the API token as an argument, from
 * the `cloudflare` host the front door uses, opened at the moment of use.
 *
 * Built on {@link CloudflareProbeService}, the one Cloudflare client Lore
 * has, so a spec's fake Cloudflare API is that class swapped out.
 */
export class CloudflareTunnelApi {
  protected readonly cf = $inject(CloudflareProbeService);

  /**
   * Creates a remotely-managed tunnel: its ingress lives at Cloudflare and
   * is written by Lore, never by a config file on the host.
   */
  async createTunnel(
    token: string,
    accountId: string,
    name: string,
  ): Promise<{ id: string }> {
    const answer = await this.call(
      "create the tunnel",
      "POST",
      `/accounts/${accountId}/cfd_tunnel`,
      token,
      { name, config_src: "cloudflare" },
    );
    const id = answer.result?.id;
    if (typeof id !== "string") {
      throw new CloudflareApiError("create the tunnel", answer);
    }
    return { id };
  }

  /**
   * The token a `cloudflared` replica runs the tunnel with.
   */
  async tunnelToken(
    token: string,
    accountId: string,
    tunnelId: string,
  ): Promise<string> {
    const answer = await this.call(
      "read the tunnel token",
      "GET",
      `/accounts/${accountId}/cfd_tunnel/${tunnelId}/token`,
      token,
    );
    if (typeof answer.data !== "string" || !answer.data) {
      throw new CloudflareApiError("read the tunnel token", answer);
    }
    return answer.data;
  }

  /**
   * Replaces the tunnel's secret. ⚠️ Replicas already connected stay
   * connected: {@link deleteConnections} is what cuts them, once the
   * replicas have restarted on the new token.
   */
  async rotateSecret(
    token: string,
    accountId: string,
    tunnelId: string,
    secret: string,
  ): Promise<void> {
    await this.call(
      "rotate the tunnel secret",
      "PATCH",
      `/accounts/${accountId}/cfd_tunnel/${tunnelId}`,
      token,
      { tunnel_secret: secret },
    );
  }

  /**
   * Drops the tunnel's connections. When `connectorId` is given only that
   * connector's; Cloudflare's `client_id` parameter.
   */
  async deleteConnections(
    token: string,
    accountId: string,
    tunnelId: string,
    connectorId?: string,
  ): Promise<void> {
    const query = connectorId
      ? `?client_id=${encodeURIComponent(connectorId)}`
      : "";
    await this.call(
      "delete the tunnel connections",
      "DELETE",
      `/accounts/${accountId}/cfd_tunnel/${tunnelId}/connections${query}`,
      token,
    );
  }

  /**
   * The tunnel's connectors, with when each connected.
   */
  async connections(
    token: string,
    accountId: string,
    tunnelId: string,
  ): Promise<Array<{ id: string; openedAt?: string }>> {
    const answer = await this.call(
      "read the tunnel connections",
      "GET",
      `/accounts/${accountId}/cfd_tunnel/${tunnelId}/connections`,
      token,
    );
    const rows = Array.isArray(answer.data) ? answer.data : [];
    return rows.flatMap((row: any) =>
      typeof row?.id === "string"
        ? [{ id: row.id, openedAt: row.conns?.[0]?.opened_at }]
        : [],
    );
  }

  /**
   * Deletes the tunnel; a tunnel already gone is not an error.
   */
  async deleteTunnel(
    token: string,
    accountId: string,
    tunnelId: string,
  ): Promise<void> {
    await this.call(
      "delete the tunnel",
      "DELETE",
      `/accounts/${accountId}/cfd_tunnel/${tunnelId}`,
      token,
      undefined,
      [404],
    );
  }

  /**
   * Writes the tunnel's whole ingress: one rule per hostname, then the
   * catch-all 404 Cloudflare requires last.
   */
  async putIngress(
    token: string,
    accountId: string,
    tunnelId: string,
    rules: TunnelIngressRule[],
  ): Promise<void> {
    await this.call(
      "write the tunnel ingress",
      "PUT",
      `/accounts/${accountId}/cfd_tunnel/${tunnelId}/configurations`,
      token,
      {
        config: {
          ingress: [
            ...rules.map((rule) => ({
              hostname: rule.hostname,
              service: rule.service,
              ...(rule.httpHostHeader
                ? { originRequest: { httpHostHeader: rule.httpHostHeader } }
                : {}),
            })),
            { service: "http_status:404" },
          ],
        },
      },
    );
  }

  /**
   * The zone a hostname belongs to on this account: the longest zone name
   * that is a suffix of it. Undefined when the account holds none.
   */
  async zoneOf(
    token: string,
    accountId: string,
    hostname: string,
  ): Promise<{ id: string; name: string } | undefined> {
    const labels = hostname.toLowerCase().split(".");
    for (let i = 0; i < labels.length - 1; i++) {
      const name = labels.slice(i).join(".");
      const answer = await this.call(
        "read the zones",
        "GET",
        `/zones?name=${encodeURIComponent(name)}&account.id=${accountId}`,
        token,
      );
      const zone = (Array.isArray(answer.data) ? answer.data : []).find(
        (row: any) => row?.name === name && typeof row?.id === "string",
      ) as { id: string; name: string } | undefined;
      if (zone) {
        return { id: zone.id, name: zone.name };
      }
    }
    return undefined;
  }

  /**
   * The DNS records of one name in a zone.
   */
  async dnsRecords(
    token: string,
    zoneId: string,
    name: string,
  ): Promise<CloudflareDnsRecord[]> {
    const answer = await this.call(
      "read the DNS records",
      "GET",
      `/zones/${zoneId}/dns_records?name=${encodeURIComponent(name)}`,
      token,
    );
    return (Array.isArray(answer.data) ? answer.data : []).filter(
      (row: any) => typeof row?.id === "string",
    ) as CloudflareDnsRecord[];
  }

  async createDnsRecord(
    token: string,
    zoneId: string,
    record: Omit<CloudflareDnsRecord, "id">,
  ): Promise<CloudflareDnsRecord> {
    const answer = await this.call(
      "write the DNS record",
      "POST",
      `/zones/${zoneId}/dns_records`,
      token,
      record,
    );
    if (typeof answer.result?.id !== "string") {
      throw new CloudflareApiError("write the DNS record", answer);
    }
    return answer.result as CloudflareDnsRecord;
  }

  async deleteDnsRecord(
    token: string,
    zoneId: string,
    recordId: string,
  ): Promise<void> {
    await this.call(
      "delete the DNS record",
      "DELETE",
      `/zones/${zoneId}/dns_records/${recordId}`,
      token,
      undefined,
      [404],
    );
  }

  /**
   * Whether the token may edit DNS in a zone (#Q4859): a read, then a
   * no-op write (a PATCH of nothing on a record, or a validation-only POST
   * when the zone has none). Cloudflare answers `10000` for a missing
   * permission on either.
   */
  async canEditDns(token: string, zoneId: string): Promise<boolean> {
    const list = await this.cf.request(
      "GET",
      `/zones/${zoneId}/dns_records?per_page=1`,
      token,
    );
    if (!list.ok) {
      return false;
    }
    const first = (Array.isArray(list.data) ? list.data : [])[0] as
      | { id?: string }
      | undefined;
    const write = first?.id
      ? await this.cf.request(
          "PATCH",
          `/zones/${zoneId}/dns_records/${first.id}`,
          token,
          {},
        )
      : await this.cf.request("POST", `/zones/${zoneId}/dns_records`, token, {
          type: "TXT",
        });
    // A validation error (400, not 10000) proves the write was allowed.
    return write.ok || (write.status === 400 && !write.errors.includes(10000));
  }

  /**
   * The Worker custom domains bound to a hostname.
   */
  async workerDomains(
    token: string,
    accountId: string,
    hostname: string,
  ): Promise<CloudflareWorkerDomain[]> {
    const answer = await this.call(
      "read the Worker custom domains",
      "GET",
      `/accounts/${accountId}/workers/domains?hostname=${encodeURIComponent(hostname)}`,
      token,
    );
    return (Array.isArray(answer.data) ? answer.data : []).filter(
      (row: any) => row?.hostname === hostname && typeof row?.id === "string",
    ) as CloudflareWorkerDomain[];
  }

  async deleteWorkerDomain(
    token: string,
    accountId: string,
    domainId: string,
  ): Promise<void> {
    await this.call(
      "detach the Worker custom domain",
      "DELETE",
      `/accounts/${accountId}/workers/domains/${domainId}`,
      token,
      undefined,
      [404],
    );
  }

  async putWorkerDomain(
    token: string,
    accountId: string,
    domain: Omit<CloudflareWorkerDomain, "id">,
  ): Promise<void> {
    await this.call(
      "attach the Worker custom domain",
      "PUT",
      `/accounts/${accountId}/workers/domains`,
      token,
      domain,
    );
  }

  /**
   * The account's notification policies of one alert type.
   */
  async notificationPolicies(
    token: string,
    accountId: string,
    alertType: string,
  ): Promise<Array<{ id: string; name: string }>> {
    const answer = await this.call(
      "read the notification policies",
      "GET",
      `/accounts/${accountId}/alerting/v3/policies`,
      token,
    );
    return (Array.isArray(answer.data) ? answer.data : []).filter(
      (row: any) => row?.alert_type === alertType,
    ) as Array<{ id: string; name: string }>;
  }

  async createNotificationPolicy(
    token: string,
    accountId: string,
    policy: {
      name: string;
      alertType: string;
      emails: string[];
      description?: string;
    },
  ): Promise<{ id: string }> {
    const answer = await this.call(
      "create the notification policy",
      "POST",
      `/accounts/${accountId}/alerting/v3/policies`,
      token,
      {
        name: policy.name,
        description: policy.description,
        alert_type: policy.alertType,
        enabled: true,
        mechanisms: { email: policy.emails.map((id) => ({ id })) },
        filters: {},
      },
    );
    return { id: String(answer.result?.id ?? "") };
  }

  protected async call(
    what: string,
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    token: string,
    body?: unknown,
    tolerated: number[] = [],
  ): Promise<CloudflareProbeResponse> {
    const answer = await this.cf.request(method, path, token, body);
    if (!answer.ok && !tolerated.includes(answer.status)) {
      throw new CloudflareApiError(what, answer);
    }
    return answer;
  }
}
