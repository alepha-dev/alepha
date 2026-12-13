import type { Machine } from "@lore/core/schemas";

/**
 * A hostname for a stack environment on a throwaway machine, with no DNS to
 * set up (#Q3137, owner 2026-11-06, folio #F1452 decision 4).
 *
 * `<env>-<stack>.<ip-with-dashes>.sslip.io`: sslip.io resolves any name that
 * ends in an IP to that IP, so the name points at the machine the moment it
 * exists, Bay's on-demand ACME obtains a real certificate for it, and nothing
 * is created in anyone's DNS or needs cleaning when the machine goes.
 *
 * A machine behind a Cloudflare tunnel has none: the name would point at an
 * address nothing listens on.
 *
 * ⚠️ One class owns the scheme, so the third-party resolver can be swapped
 * for a Lore-owned zone later without touching a caller.
 */
export class TestHostnameResolver {
  /**
   * The zone the hostname ends in.
   */
  protected readonly zone = "sslip.io";

  /**
   * The hostname, or `undefined` when the machine's public address is not
   * known or is not IPv4 (the dashed form this scheme writes), or when the
   * machine serves through a tunnel.
   */
  hostnameFor(
    machine: Pick<Machine, "publicIp"> & Partial<Pick<Machine, "config">>,
    stack: string,
    env: string,
  ): string | undefined {
    const config = machine.config as
      | { apps?: { ingress?: { mode?: string } } }
      | undefined;
    if (config?.apps?.ingress?.mode === "cloudflare") {
      return undefined;
    }
    const ip = machine.publicIp;
    if (!ip || !/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) {
      return undefined;
    }
    const label = `${env}-${stack}`.toLowerCase().replace(/[^a-z0-9-]/g, "-");
    return `${label.slice(0, 63).replace(/-+$/, "")}.${ip.replaceAll(".", "-")}.${this.zone}`;
  }
}
