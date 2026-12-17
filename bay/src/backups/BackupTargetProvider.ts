import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";

import { ConfigStore } from "../config/ConfigStore.ts";
import { BackupStore } from "./BackupStore.ts";
import { type BackupTarget, DirTarget, S3Target } from "./BackupTarget.ts";

/**
 * Resolves and caches the configured backup target (`S3Target` or `DirTarget`)
 * from `ConfigStore`, decoupled from the daemon-only `Backups` coordinator so
 * CLI doctor checks can inspect and probe the backup target without pulling in
 * the daemon module graph.
 */
export class BackupTargetProvider {
  protected readonly config = $inject(ConfigStore);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected cached?: { signature: string; store: BackupStore };

  /** Overridden by specs to substitute a fake target without writing config. */
  public targetOverride?: BackupTarget;

  /** The configured target's store, or undefined when backups have nowhere to go. */
  public target(): BackupStore | undefined {
    if (this.targetOverride) {
      if (this.cached?.store.target !== this.targetOverride) {
        this.cached = {
          signature: "override",
          store: new BackupStore(this.targetOverride, () =>
            this.dateTime.now().toDate(),
          ),
        };
      }
      return this.cached.store;
    }
    const b = this.config.current.apps.backup;
    const signature = JSON.stringify(b);
    if (this.cached?.signature === signature) return this.cached.store;
    let target: BackupTarget | undefined;
    if (
      b.target === "s3" &&
      b.endpoint &&
      b.bucket &&
      b.accessKeyId &&
      b.secretAccessKey
    ) {
      target = new S3Target({
        endpoint: b.endpoint,
        bucket: b.bucket,
        prefix: b.prefix,
        region: b.region,
        accessKeyId: b.accessKeyId,
        secretAccessKey: b.secretAccessKey,
        signingKey: b.signingKey,
      });
    } else if (b.target === "dir" && b.path) {
      target = new DirTarget(b.path);
    }
    if (!target) return undefined;
    this.cached = {
      signature,
      store: new BackupStore(target, () => this.dateTime.now().toDate()),
    };
    return this.cached.store;
  }

  /** Probe the configured target once without updating daemon health state. */
  public async probe(): Promise<
    | { ok: true; label: string }
    | {
        ok: false;
        status: "unconfigured" | "error";
        label?: string;
        error?: string;
      }
  > {
    const store = this.target();
    if (!store) return { ok: false, status: "unconfigured" };
    try {
      await store.target.probe();
      return { ok: true, label: store.target.label };
    } catch (error) {
      return {
        ok: false,
        status: "error",
        label: store.target.label,
        error: ((error as Error).message ?? String(error)).slice(0, 500),
      };
    }
  }
}
