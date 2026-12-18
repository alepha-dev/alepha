/**
 * Zero-dependency notification hub for host configuration/secret mutations
 * (app `.env`, stack vars/registries/deploys, storage migration, secret
 * restoration) that schedule a debounced host backup (#Q5434). Deliberately
 * separate from `StateStore`, which writes every minute for metrics.
 */
export class HostChangeNotifier {
  protected readonly listeners: Array<(reason: string) => void> = [];

  public onChange(listener: (reason: string) => void): void {
    this.listeners.push(listener);
  }

  public notify(reason: string): void {
    for (const listener of this.listeners) {
      listener(reason);
    }
  }
}
