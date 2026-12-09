import type { Host } from "@lore/core/schemas";

/**
 * A hostname for a stack environment on a throwaway host, with no DNS to
 * set up (#Q3137, owner 2026-11-06, folio #F1452 decision 4).
 *
 * `<env>-<stack>.<ip-with-dashes>.sslip.io`: sslip.io resolves any name that
 * ends in an IP to that IP, so the name points at the machine the moment it
 * exists, Bay's on-demand ACME obtains a real certificate for it, and nothing
 * is created in anyone's DNS or needs cleaning when the host goes.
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
   * Whether a host can have test names at all: not once its front door
   * closed its public ports (#Q4874), since the name points at the
   * machine's address and nothing listens there any more.
   */
  serves(host: Partial<Pick<Host, "frontDoor" | "publicListeners">>): boolean {
    return !(
      host.frontDoor === "cloudflare" && host.publicListeners === "closed"
    );
  }

  /**
   * The hostname, or `undefined` when the host's public address is not
   * known or is not IPv4 (the dashed form this scheme writes), or when the
   * host serves no test name ({@link serves}).
   */
  hostnameFor(
    host: Pick<Host, "publicIp"> &
      Partial<Pick<Host, "frontDoor" | "publicListeners">>,
    stack: string,
    env: string,
  ): string | undefined {
    if (!this.serves(host)) {
      return undefined;
    }
    const ip = host.publicIp;
    if (!ip || !/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) {
      return undefined;
    }
    const label = `${env}-${stack}`.toLowerCase().replace(/[^a-z0-9-]/g, "-");
    return `${label.slice(0, 63).replace(/-+$/, "")}.${ip.replaceAll(".", "-")}.${this.zone}`;
  }
}
