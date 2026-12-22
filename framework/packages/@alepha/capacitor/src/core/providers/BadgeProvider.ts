/**
 * The number on the app's icon.
 *
 * The base implementation does nothing: a plain browser has no icon to put it
 * on. Inside a native shell, {@link AlephaCapacitor} substitutes
 * {@link NativeBadgeProvider}. In specs, substitute
 * {@link MemoryBadgeProvider}.
 */
export class BadgeProvider {
  /**
   * True when this app can put a number on its icon: on iOS, with the plugin
   * compiled into the shell.
   */
  public isAvailable(): boolean {
    return false;
  }

  /**
   * Puts this number on the icon; 0 takes it away.
   */
  public async set(_count: number): Promise<void> {}
}
