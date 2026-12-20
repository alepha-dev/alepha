import { Alepha } from "alepha";

import type { DesktopLogs } from "./DesktopLogs.ts";

/**
 * {@link DesktopLogs}`.rotate` for the supervisor Worker, which runs no
 * container of its own: one is created on first use.
 */
export class DesktopLogRotator {
  protected logs?: Promise<DesktopLogs>;

  public async rotate(file: string): Promise<void> {
    const logs = await this.load();
    await logs.rotate(file);
  }

  protected async load(): Promise<DesktopLogs> {
    if (!this.logs) {
      const pending = this.createLogs();
      this.logs = pending;
      pending.catch(() => {
        if (this.logs === pending) {
          this.logs = undefined;
        }
      });
    }
    return this.logs;
  }

  protected async createLogs(): Promise<DesktopLogs> {
    const { AlephaDesktopShell, DesktopLogs } = await import("../index.ts");
    const alepha = Alepha.create({
      env: { NODE_ENV: "production", LOG_LEVEL: "warn" },
    }).with(AlephaDesktopShell);
    return alepha.inject(DesktopLogs);
  }
}
