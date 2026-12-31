import { connect, createServer, type Server, type Socket } from "node:net";
import {
  createSecureContext,
  createServer as createTlsServer,
  type SecureContext,
} from "node:tls";

import { AlephaError } from "alepha";

/** A certificate and its key, PEM. */
export interface CertPair {
  cert: string;
  key: string;
}

/** One public TCP port: where it forwards, and how it terminates TLS. */
export interface TcpForward {
  /** The loopback port Compose published the service's container port on. */
  target: number;
  /**
   * TLS terminated here for these names (SNI), the first the default for a
   * client that names none or another. `certFor` is read on every
   * handshake, so a renewed certificate is served from the next connection
   * on, with no port reopened.
   */
  tls?: { names: string[]; certFor: (name: string) => CertPair | undefined };
}

/**
 * The raw TCP ports stacks open (`x-lore.tcp`): each public port forwards
 * every connection to the loopback port the service is published on, with
 * TLS terminated here when the stack asks (`x-lore.tls`).
 *
 * `sync` opens exactly the ports asked for and closes the others; a port
 * whose target or names changed is reopened. Connections already open stay
 * until either side closes them.
 *
 * A port is bound with `reusePort`: during a handoff the successor listens
 * on it before its predecessor lets go, so no connection is refused (#Q6459),
 * and the predecessor hands it the new ones before `stop` (`ListenerDivert`),
 * so none is reset in the queue of a listener that closes (#Q6682).
 * Two listeners of this very process would share it as silently, so syncs
 * run one at a time, and the ports Bay itself serves on never come here.
 *
 * `stop` ends them too: a long-lived client (an MQTT device) never closes
 * its side, and an open socket keeps the process alive, so a Bay handing
 * over to its successor would never exit. The client reconnects to the Bay
 * that took over.
 */
export class TcpForwarder {
  protected readonly open = new Map<
    number,
    { server: Server; signature: string; forward: TcpForward }
  >();

  /** Every socket a forwarded connection holds, both ends, on every port. */
  protected readonly sockets = new Set<Socket>();

  /** The sync under way: the next one starts once it is done. */
  protected syncing: Promise<unknown> = Promise.resolve();

  /** The address public ports bind; a spec binds loopback. */
  public hostname = "0.0.0.0";

  public ports(): number[] {
    return [...this.open.keys()].sort((a, b) => a - b);
  }

  /** Open what `forwards` asks for; answer the ports that could not be opened. */
  public sync(forwards: Map<number, TcpForward>): Promise<Map<number, Error>> {
    const run = this.syncing.then(() => this.syncNow(forwards));
    this.syncing = run.catch(() => {});
    return run;
  }

  protected async syncNow(
    forwards: Map<number, TcpForward>,
  ): Promise<Map<number, Error>> {
    const failed = new Map<number, Error>();
    for (const [port, entry] of this.open) {
      const want = forwards.get(port);
      if (!want || TcpForwarder.signature(want) !== entry.signature) {
        entry.server.close();
        this.open.delete(port);
      } else entry.forward.tls = want.tls;
    }
    for (const [port, forward] of forwards) {
      if (this.open.has(port)) continue;
      try {
        this.open.set(port, {
          server: await this.listen(port, forward),
          signature: TcpForwarder.signature(forward),
          forward,
        });
      } catch (error) {
        failed.set(port, error as Error);
      }
    }
    return failed;
  }

  public stop(): void {
    for (const entry of this.open.values()) entry.server.close();
    this.open.clear();
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
  }

  protected async listen(port: number, forward: TcpForward): Promise<Server> {
    const pipe = (client: Socket) => {
      const upstream = connect({ host: "127.0.0.1", port: forward.target });
      for (const socket of [client, upstream]) {
        this.sockets.add(socket);
        socket.once("close", () => this.sockets.delete(socket));
      }
      client.on("error", () => upstream.destroy());
      upstream.on("error", () => client.destroy());
      client.pipe(upstream).pipe(client);
    };
    let server: Server;
    if (forward.tls) {
      // One context per name, rebuilt only when its certificate changes.
      const contexts = new Map<
        string,
        { pem: string; context: SecureContext }
      >();
      const contextFor = (name: string): SecureContext | undefined => {
        const pair = forward.tls?.certFor(name);
        if (!pair) return undefined;
        const cached = contexts.get(name);
        if (cached?.pem === pair.cert) return cached.context;
        const context = createSecureContext(pair);
        contexts.set(name, { pem: pair.cert, context });
        return context;
      };
      server = createTlsServer(
        {
          SNICallback: (servername, done) => {
            const names = forward.tls?.names ?? [];
            const name = names.includes(servername) ? servername : names[0];
            const context = name ? contextFor(name) : undefined;
            if (context) done(null, context);
            else done(new AlephaError(`no certificate for ${servername}`));
          },
        },
        pipe,
      );
    } else server = createServer(pipe);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen({ port, host: this.hostname, reusePort: true }, () => {
        server.off("error", reject);
        resolve();
      });
    });
    return server;
  }

  protected static signature(forward: TcpForward): string {
    return JSON.stringify({
      target: forward.target,
      names: forward.tls?.names,
    });
  }
}
