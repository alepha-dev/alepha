/** A replica as the proxy picks it: its index and its loopback port. */
export interface PoolMember {
  index: number;
  port: number;
}

/**
 * What the proxy knows of each app's replicas between requests: how many
 * requests each is answering, and whose turn it is. HTTP goes to the
 * replica with the fewest requests in flight, ties broken in turn;
 * WebSocket upgrades go round-robin, one connection at a time. No sticky
 * sessions: an app shares its state through REDIS_URL.
 */
export class ReplicaPool {
  /** Methods retried after a reset that may have reached the app: they change nothing. */
  public static readonly IDEMPOTENT_METHODS = new Set([
    "GET",
    "HEAD",
    "OPTIONS",
  ]);

  /**
   * A fetch error that means nothing reached the app: the connection was
   * refused or could not be opened. Any method is safe to send elsewhere.
   */
  public static isDialFailure(code: string): boolean {
    return [
      "ConnectionRefused",
      "ECONNREFUSED",
      "FailedToOpenSocket",
      "EHOSTUNREACH",
      "ENETUNREACH",
      "ENOTFOUND",
    ].includes(code);
  }

  protected readonly inFlight = new Map<number, number>();
  protected readonly turns = new Map<string, number>();

  /** Requests the replica on `port` is answering now. */
  public busy(port: number): number {
    return this.inFlight.get(port) ?? 0;
  }

  protected turn(key: string): number {
    const n = this.turns.get(key) ?? 0;
    this.turns.set(key, n + 1);
    return n;
  }

  /** The replica with the fewest requests in flight, ties in turn. */
  public pick(key: string, members: PoolMember[]): PoolMember | undefined {
    if (!members.length) return undefined;
    const least = Math.min(...members.map((m) => this.busy(m.port)));
    const ties = members.filter((m) => this.busy(m.port) === least);
    return ties[this.turn(key) % ties.length];
  }

  /** The next replica in turn, whatever its load: a WebSocket stays where it lands. */
  public next(key: string, members: PoolMember[]): PoolMember | undefined {
    if (!members.length) return undefined;
    return members[this.turn(`ws:${key}`) % members.length];
  }

  /** Count a request on `port` until the returned release is called (once; again is a no-op). */
  public acquire(port: number): () => void {
    this.inFlight.set(port, this.busy(port) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const n = this.busy(port) - 1;
      if (n > 0) this.inFlight.set(port, n);
      else this.inFlight.delete(port);
    };
  }
}
