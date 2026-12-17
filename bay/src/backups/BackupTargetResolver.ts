import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";

import { ConfigStore } from "../config/ConfigStore.ts";
import { BackupStore } from "./BackupStore.ts";
import { type BackupTarget, DirTarget, S3Target } from "./BackupTarget.ts";

export interface TargetProbeResult {
  status: "unconfigured" | "ok" | "fail";
  label?: string;
  error?: string;
}

/**
 * Resolves and probes the configured backup target (`s3` or `dir`) without
 * pulling the full daemon `Backups` scheduler/orchestrator into CLI checks.
 */
export class BackupTargetResolver {
  protected readonly config = $inject(ConfigStore);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected cached?: { signature: string; store: BackupStore };

  /** A spec swaps in a fake target here rather than touching real S3. */
  public targetOverride?: BackupTarget;

  /** The configured target's store, or undefined when backups have nowhere to go. */
  public target(): BackupStore | undefined {
    if (this.targetOverride) {
      if (this.cached?.signature !== "override") {
        this.cached = {
          signature: "override",
          store: new BackupStore(this.targetOverride, this.dateTime),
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
      });
    } else if (b.target === "dir" && b.path) {
      target = new DirTarget(b.path);
    }
    if (!target) return undefined;
    this.cached = {
      signature,
      store: new BackupStore(target, this.dateTime),
    };
    return this.cached.store;
  }

  /** One-shot connectivity check used by `bay doctor`. */
  public async probeOnce(): Promise<TargetProbeResult> {
    const store = this.target();
    if (!store) return { status: "unconfigured" };
    try {
      await store.target.probe();
      return { status: "ok", label: store.target.label };
    } catch (error) {
      return {
        status: "fail",
        label: store.target.label,
        error: (error as Error).message.slice(0, 500),
      };
    }
  }
}
