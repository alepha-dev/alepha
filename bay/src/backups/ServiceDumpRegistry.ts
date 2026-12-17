import { BackupRefused } from "../errors/BayErrors.ts";

export interface ServiceDumpHandler {
  backup(
    stack: string,
    env: string,
    service: string,
    options?: { trigger?: string; tag?: string },
  ): Promise<Record<string, unknown>>;
  list(stack: string, env: string, service: string): Promise<unknown[]>;
  restore(
    stack: string,
    env: string,
    service: string,
    key?: string,
    options?: { reason?: string; trigger?: "cli" | "console" },
  ): Promise<Record<string, unknown>>;
  verify?(
    stack: string,
    env: string,
    service: string,
    key?: string,
  ): Promise<Record<string, unknown>>;
  isStopped?(stack: string, env: string): boolean;
}

/**
 * Registry bridging {@link StackCommands} / {@link StackBackups} and
 * {@link Backups} for Compose-member service dumps, replacing the mutable
 * `Backups.serviceDumps` property.
 */
export class ServiceDumpRegistry {
  protected handler?: ServiceDumpHandler;

  public register(handler: ServiceDumpHandler): void {
    this.handler = handler;
  }

  public current(): ServiceDumpHandler | undefined {
    return this.handler;
  }

  public require(): ServiceDumpHandler {
    if (!this.handler) {
      throw new BackupRefused("stacks are not running on this Bay");
    }
    return this.handler;
  }
}
