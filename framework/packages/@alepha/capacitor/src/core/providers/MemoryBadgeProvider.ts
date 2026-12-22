import { BadgeProvider } from "./BadgeProvider.ts";

/**
 * Keeps the icon's number in memory, for specs.
 */
export class MemoryBadgeProvider extends BadgeProvider {
  public available = true;
  public count = 0;

  public override isAvailable(): boolean {
    return this.available;
  }

  public override async set(count: number): Promise<void> {
    this.count = count;
  }
}
