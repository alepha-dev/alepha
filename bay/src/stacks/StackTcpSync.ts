import { $inject } from "alepha";
import { $logger } from "alepha/logger";

import { ConfigStore } from "../config/ConfigStore.ts";
import { caddyCertFor, caddyDirs } from "../helpers/caddy.ts";
import { StackStore } from "./StackStore.ts";
import { type TcpForward, TcpForwarder } from "./TcpForwarder.ts";

/**
 * Keeps public TCP and TLS-terminated ports open for every running stack
 * environment, reading Caddy's live certificates on every handshake.
 */
export class StackTcpSync {
  protected readonly log = $logger();
  protected readonly config = $inject(ConfigStore);
  protected readonly stackStore = $inject(StackStore);
  public readonly tcp = new TcpForwarder();

  /**
   * Open exactly the TCP ports every running stack environment asks for.
   * A TLS port serves the certificate Caddy holds for the name the client
   * asks for among the environment's domains, read on every handshake, so a
   * renewal is served from the next connection on.
   */
  public async sync(): Promise<void> {
    const forwards = new Map<number, TcpForward>();
    const root = this.stackStore.currentRoot;
    const data = root ? caddyDirs(root).data : undefined;
    const reserved = this.reservedPorts();
    for (const e of this.stackStore.list()) {
      if (e.stopped) continue;
      const names = [
        ...new Set([
          ...e.routes.map((r) => r.domain),
          ...this.stackStore.members(e.stack, e.env).flatMap((m) => m.domains),
        ]),
      ];
      for (const [pub, target] of Object.entries(e.tcp)) {
        const port = Number(pub);
        if (reserved.has(port)) {
          this.log.error(
            "A stack's TCP port is one Bay serves HTTP on: it stays closed",
            { stack: StackStore.stackKey(e.stack, e.env), port },
          );
          continue;
        }
        if (!e.tcpTls.includes(port)) {
          forwards.set(port, { target });
          continue;
        }
        if (!data || !names.length) {
          this.log.warn(
            "A stack's TLS port has no domain to serve a certificate for",
            {
              stack: StackStore.stackKey(e.stack, e.env),
              port,
            },
          );
          continue;
        }
        forwards.set(port, {
          target,
          tls: { names, certFor: (name) => caddyCertFor(data, name) },
        });
      }
    }
    for (const [port, error] of await this.tcp.sync(forwards))
      this.log.error("Could not open a stack's TCP port", { port, error });
  }

  /**
   * The ports Bay's own HTTP listeners hold. They are bound with
   * `reusePort`, as the forwarder's are, and by the same user: the kernel
   * would share one between the two instead of refusing the second.
   */
  protected reservedPorts(): Set<number> {
    const { proxy, ingress } = this.config.current.apps;
    return new Set(
      ingress.mode === "caddy" ? [proxy.port, 80, 443] : [proxy.port],
    );
  }
}
