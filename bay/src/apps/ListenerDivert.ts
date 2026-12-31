import { dlopen, FFIType, ptr } from "bun:ffi";
import { readdirSync, readFileSync, readlinkSync } from "node:fs";

import { $inject } from "alepha";
import { $logger } from "alepha/logger";

import { ConfigStore } from "../config/ConfigStore.ts";

/** A listening TCP socket, as `/proc/net/tcp` prints it. */
export interface ListeningSocket {
  /** The local address and port, in the kernel's own hexadecimal. */
  address: string;
  inode: string;
}

/**
 * Lets a listener bound with `reusePort` leave without refusing anybody
 * (#Q6668).
 *
 * During a handoff two Bays listen on one port, and the kernel spreads new
 * connections over both. A connection it queued on the listener that closes
 * is not moved to the other one: it is reset, and the visitor sees an error.
 * So before it closes, the leaving Bay asks the kernel to send every new
 * connection to the other listener, and accepts what its own queue still
 * holds.
 *
 * The request is a one-instruction classic BPF program answering a listener's
 * index in the group: 1, the second to have come, the successor. Once the
 * first has closed there is no index 1, and the kernel spreads as before.
 * Linux only, and needs no privilege. Where it cannot be done, the listener
 * closes as it did, and says so in the log.
 */
export class ListenerDivert {
  protected static readonly SOL_SOCKET = 1;
  protected static readonly SO_ATTACH_REUSEPORT_CBPF = 51;
  protected static readonly SO_DETACH_REUSEPORT_BPF = 68;
  /** `BPF_RET | BPF_K`: answer the constant. */
  protected static readonly BPF_RET = 6;
  protected static readonly SUCCESSOR_INDEX = 1;

  /** How long the connections under way take to be queued, then accepted. */
  public settleMillis = 250;

  protected readonly log = $logger();
  protected readonly config = $inject(ConfigStore);

  /**
   * Send the new connections on `ports` to the other process listening
   * there, then wait for the ones already queued here to be accepted. With
   * no other listener, returns at once.
   */
  public async leave(ports: number[]): Promise<void> {
    const shared = ports.flatMap((port) => this.fds(port, true));
    if (!shared.length) return;
    if (this.setOption(shared, "attach")) await Bun.sleep(this.settleMillis);
  }

  /**
   * Forget what a predecessor asked for on `port`, once it has left: kept,
   * the next successor would get every connection before it is ready.
   */
  public settle(port: number): void {
    const own = this.fds(port, false);
    if (own.length) this.setOption(own, "detach");
  }

  /** The listening sockets on `port` in a `/proc/net/tcp` table. */
  public static listening(table: string, port: number): ListeningSocket[] {
    const out: ListeningSocket[] = [];
    for (const line of table.split("\n").slice(1)) {
      const columns = line.trim().split(/\s+/);
      const [, address, , state] = columns;
      const inode = columns[9];
      if (state !== "0A" || !address || !inode) continue;
      if (Number.parseInt(address.split(":")[1] ?? "", 16) !== port) continue;
      out.push({ address, inode });
    }
    return out;
  }

  /**
   * This process's listeners on `port`: all of them, or only those another
   * process shares.
   */
  protected fds(port: number, sharedOnly: boolean): number[] {
    if (this.config.platform !== "linux") return [];
    try {
      const sockets = ["tcp", "tcp6"].flatMap((name) => {
        try {
          return ListenerDivert.listening(
            readFileSync(`/proc/self/net/${name}`, "utf8"),
            port,
          );
        } catch {
          // No IPv6 on this machine.
          return [];
        }
      });
      if (!sockets.length) return [];
      const own = new Map<string, number>();
      for (const fd of readdirSync("/proc/self/fd")) {
        try {
          const inode = /^socket:\[(\d+)\]$/.exec(
            readlinkSync(`/proc/self/fd/${fd}`),
          )?.[1];
          if (inode) own.set(inode, Number(fd));
        } catch {
          // Closed since it was listed.
        }
      }
      return sockets
        .filter(
          (socket) =>
            own.has(socket.inode) &&
            (!sharedOnly ||
              sockets.some(
                (other) =>
                  other.address === socket.address && !own.has(other.inode),
              )),
        )
        .map((socket) => own.get(socket.inode)!);
    } catch (error) {
      this.log.warn("The listeners of this Bay could not be read", { error });
      return [];
    }
  }

  /** Whether every socket took the option. */
  protected setOption(fds: number[], action: "attach" | "detach"): boolean {
    try {
      const libc = dlopen("libc.so.6", {
        setsockopt: {
          args: [
            FFIType.i32,
            FFIType.i32,
            FFIType.i32,
            FFIType.ptr,
            FFIType.u32,
          ],
          returns: FFIType.i32,
        },
      });
      try {
        // struct sock_filter { u16 code; u8 jt; u8 jf; u32 k; }
        const instruction = new Uint8Array(8);
        const code = new DataView(instruction.buffer);
        code.setUint16(0, ListenerDivert.BPF_RET, true);
        code.setUint32(4, ListenerDivert.SUCCESSOR_INDEX, true);
        // struct sock_fprog { u16 len; struct sock_filter *filter; }
        const program = new Uint8Array(16);
        const header = new DataView(program.buffer);
        header.setUint16(0, 1, true);
        header.setBigUint64(8, BigInt(ptr(instruction)), true);

        const option =
          action === "attach"
            ? ListenerDivert.SO_ATTACH_REUSEPORT_CBPF
            : ListenerDivert.SO_DETACH_REUSEPORT_BPF;
        const taken = fds.filter(
          (fd) =>
            libc.symbols.setsockopt(
              fd,
              ListenerDivert.SOL_SOCKET,
              option,
              ptr(program),
              program.byteLength,
            ) === 0,
        );
        // Detaching where nothing was attached is refused, and is no fault.
        if (action === "attach" && taken.length < fds.length) {
          this.log.warn(
            "The kernel refused to divert new connections: a few may be reset while this Bay leaves",
          );
        }
        return taken.length > 0;
      } finally {
        libc.close();
      }
    } catch (error) {
      if (action === "attach") {
        this.log.warn(
          "New connections could not be diverted: a few may be reset while this Bay leaves",
          { error },
        );
      }
      return false;
    }
  }
}
