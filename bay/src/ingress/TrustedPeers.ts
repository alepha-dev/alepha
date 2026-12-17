/**
 * Peers whose `Cf-Connecting-Ip` / edge headers {@link AppProxy} trusts.
 *
 * Replaces direct cross-module mutation of `AppProxy.trustedPeers` from
 * {@link IngressSupervisor}.
 */
export class TrustedPeers {
  protected peers = new Set<string>();

  public set(peers: Iterable<string>): void {
    this.peers = new Set(peers);
  }

  public add(peer: string): void {
    this.peers.add(peer);
  }

  public clear(): void {
    this.peers.clear();
  }

  public has(peer: string): boolean {
    return this.peers.has(peer);
  }

  public list(): string[] {
    return [...this.peers];
  }

  public get size(): number {
    return this.peers.size;
  }
}
