export type ReplicaDrainer = (
  ports: number[],
  graceMillis: number,
) => Promise<void>;

/**
 * Shared replica pool health and graceful drain coordinator between
 * {@link AppProxy} and {@link AppSupervisor}.
 *
 * Replaces cross-module mutable properties (`AppSupervisor.ejected` and
 * `AppSupervisor.drainer`) with explicit methods on a focused DI service.
 */
export class ReplicaHealth {
  protected readonly ejectedPorts = new Set<number>();
  protected drainer?: ReplicaDrainer;

  /** Register the proxy's graceful drain handler. */
  public registerDrainer(drainer: ReplicaDrainer): void {
    this.drainer = drainer;
  }

  /** Wait for in-flight HTTP/WS traffic on `ports` to drain, up to `graceMillis`. */
  public async drain(ports: number[], graceMillis: number): Promise<void> {
    if (!this.drainer) return;
    await this.drainer(ports, graceMillis);
  }

  public isEjected(port: number): boolean {
    return this.ejectedPorts.has(port);
  }

  /** Mark `port` ejected; returns `false` if already ejected. */
  public eject(port: number): boolean {
    if (this.ejectedPorts.has(port)) return false;
    this.ejectedPorts.add(port);
    return true;
  }

  /** Re-admit `port`; returns `true` if it was ejected. */
  public rejoin(port: number): boolean {
    return this.ejectedPorts.delete(port);
  }

  public clearPorts(ports: Iterable<number>): void {
    for (const port of ports) this.ejectedPorts.delete(port);
  }

  public clear(): void {
    this.ejectedPorts.clear();
  }
}
