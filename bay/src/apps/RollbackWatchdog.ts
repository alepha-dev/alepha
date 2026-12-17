import { $inject, AlephaError } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";

import { type AppRecord, type AppVolume, AppStore } from "./AppStore.ts";
import { ContainerSpecBuilder } from "./ContainerSpecBuilder.ts";

/** What a rollback restores for an image app: the record it ran before. */
export interface ImageRollbackTarget {
  image: string;
  release: string;
  containerPort?: number;
  healthPath?: string;
  volumes?: AppVolume[];
}

/** An archive app's release name, or an image app's previous image. */
export type RollbackTarget = string | ImageRollbackTarget;

/**
 * Watches a newly deployed release for its first two minutes and triggers
 * automatic rollback to the previous release after consecutive health check
 * failures.
 */
export class RollbackWatchdog {
  public static readonly WINDOW_MILLIS = 2 * 60_000;
  public static readonly INTERVAL_MILLIS = 10_000;
  public static readonly THRESHOLD = 3;

  protected readonly log = $logger();
  protected readonly store = $inject(AppStore);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly watches = new Map<string, AbortController>();

  public cancel(key: string): void {
    this.watches.get(key)?.abort();
    this.watches.delete(key);
  }

  public cancelAll(): void {
    for (const controller of this.watches.values()) controller.abort();
    this.watches.clear();
  }

  public watch(
    app: AppRecord,
    previous: RollbackTarget,
    hooks: {
      claim: (key: string, what: string) => () => void;
      rollbackTo: (app: AppRecord, target: RollbackTarget) => Promise<void>;
      windowMillis?: number;
      intervalMillis?: number;
    },
  ): Promise<"held" | "rolled-back" | "cancelled" | "failed"> {
    const key = AppStore.appKey(app.name, app.env);
    this.cancel(key);
    if (app.static) return Promise.resolve("held");
    const targetLabel =
      typeof previous === "string" ? previous : previous.release;
    const controller = new AbortController();
    this.watches.set(key, controller);
    const signal = controller.signal;
    const windowMillis = hooks.windowMillis ?? RollbackWatchdog.WINDOW_MILLIS;
    const intervalMillis =
      hooks.intervalMillis ?? RollbackWatchdog.INTERVAL_MILLIS;
    return (async () => {
      const until = this.dateTime.nowMillis() + windowMillis;
      let failures = 0;
      let reason = "";
      while (this.dateTime.nowMillis() < until && !signal.aborted) {
        await this.dateTime.wait(intervalMillis, { signal });
        if (signal.aborted) break;
        const current = this.store.get(key);
        try {
          const problems = await Promise.all(
            (current?.replicas?.length
              ? current.replicas
              : [{ index: 1, port: 0 }]
            ).map(async (r) => {
              const problem = await ContainerSpecBuilder.checkHealth(
                r.port,
                app.healthPath,
              );
              return problem ? `replica #${r.index}: ${problem}` : undefined;
            }),
          );
          const problem = problems.find(Boolean);
          if (problem) throw new AlephaError(problem);
          failures = 0;
        } catch (error) {
          failures++;
          reason = (error as Error).message;
          if (failures >= RollbackWatchdog.THRESHOLD) break;
        }
      }
      if (this.watches.get(key) === controller) this.watches.delete(key);
      if (signal.aborted) return "cancelled";
      if (failures < RollbackWatchdog.THRESHOLD) {
        this.log.info("Release held up", { app: key, release: app.release });
        return "held";
      }
      let release: () => void;
      try {
        release = hooks.claim(key, "rollback");
      } catch {
        return "cancelled";
      }
      const current = this.store.get(key);
      if (!current || current.release !== app.release || current.stopped) {
        release();
        return "cancelled";
      }
      this.log.error("Release failed its health window, rolling back", {
        app: key,
        bad: app.release,
        to: targetLabel,
        reason,
      });
      try {
        await hooks.rollbackTo(current, previous);
        this.log.warn("Rolled back", { app: key, now: targetLabel });
        return "rolled-back";
      } catch (error) {
        this.log.error("ROLLBACK FAILED, the app is down", { app: key, error });
        return "failed";
      } finally {
        release();
      }
    })();
  }
}
