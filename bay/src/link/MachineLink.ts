import {
  MACHINE_ENROLMENT_PREFIX,
  MACHINE_LOCAL_CONFIG_SECTION,
  MACHINE_WS_PATH,
  type MachineApi,
  type MachineClientFrame,
  type MachineCommandFrame,
  type MachineConfigFrame,
  machineServerFrameSchema,
} from "@lore/core/machine";
import { $inject } from "alepha";
import { $logger } from "alepha/logger";
import { LinkProvider, type RemoteVirtualClient } from "alepha/server/links";

import type { JsonObject } from "../config/colonPath.ts";
import { ConfigStore } from "../config/ConfigStore.ts";
import { StateStore } from "../config/StateStore.ts";
import { BayInfo } from "../core/BayInfo.ts";
import type { BayPathSet } from "../core/BayPaths.ts";
import { BayDaemon } from "../daemon/BayDaemon.ts";

/**
 * What a command handler is given: the machine API, and the one way to say
 * where the command stands.
 */
export interface CommandContext {
  api: RemoteVirtualClient<MachineApi>;
  ack: (
    status: "running" | "done" | "failed",
    detail?: { step?: string; reason?: string },
  ) => void;
}

/**
 * A handler resolves once the command is done, or with `"deferred"` when
 * another process acknowledges it (the Bay an upgrade hands over to).
 */
export type CommandHandler = (
  command: MachineCommandFrame,
  context: CommandContext,
) => Promise<void | "deferred">;

/**
 * The link to Lore: one outbound WebSocket on `/ws/machines`, held open with
 * backoff, and the machine API (`$client<MachineApi>`) for everything that
 * carries bytes or a secret.
 *
 * On start, an enrolment token in `lore:token` is traded for the machine's
 * bearer first, and the bearer written over it. On every open the link says
 * `hello` and sends what it spooled while down (acks and events; stats are
 * dropped, a later one replaces them). Lore answers with its config when
 * the machine runs an older revision, then every command not yet
 * acknowledged.
 *
 * A command runs once per id: a redelivery of a settled one gets its last
 * ack again, and one still running is left alone. Modules register a
 * handler per kind with {@link handle}; a kind nobody handles is failed.
 */
export class MachineLink {
  /** Most frames kept while the link is down. */
  public static readonly SPOOL_LIMIT = 1000;

  /** Backoff bounds between reconnects. */
  public static readonly BACKOFF_MIN_MILLIS = 1000;
  public static readonly BACKOFF_MAX_MILLIS = 60_000;

  protected readonly log = $logger();
  protected readonly daemon = $inject(BayDaemon);
  protected readonly config = $inject(ConfigStore);
  protected readonly state = $inject(StateStore);
  protected readonly info = $inject(BayInfo);
  protected readonly links = $inject(LinkProvider);
  protected readonly handlers = new Map<string, CommandHandler>();
  protected readonly running = new Set<string>();
  protected readonly settled = new Map<string, MachineClientFrame>();
  protected readonly welcomeListeners: Array<() => void | Promise<void>> = [];
  protected welcomes = 0;
  protected welcomedSocket?: WebSocket;
  protected readonly spool: MachineClientFrame[] = [];
  protected paths?: BayPathSet;
  protected socket?: WebSocket;
  protected retry?: ReturnType<typeof setTimeout>;
  protected attempts = 0;
  protected stopped = true;
  protected target?: string;
  /** The modules the last hello carried. */
  protected helloModules?: string[];

  constructor() {
    this.daemon.register({
      name: "link",
      start: ({ paths }) => this.start(paths),
      stop: () => this.stop(),
    });
    this.config.onChange((next, previous) => {
      if (this.stopped) return;
      if (
        next.lore.url !== previous?.lore.url ||
        next.lore.token !== previous?.lore.token
      ) {
        void this.restart();
        return;
      }
      // A module turned on or off over an open link (Lore's config, or
      // `bay set`): Lore knows the modules from the hello alone, and the
      // inventory goes on its welcome, so say hello again. Without it Lore
      // never learns runners came on, and lists no agent host, until the
      // link reconnects.
      if (this.modules().join() !== this.helloModules?.join()) {
        this.sayHello();
      }
    });
  }

  /**
   * Run `handler` for every command of `kind`.
   */
  public handle(kind: string, handler: CommandHandler): void {
    if (this.handlers.has(kind)) {
      throw new Error(`A handler for "${kind}" is registered twice`);
    }
    this.handlers.set(kind, handler);
  }

  public get connected(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  /**
   * Counts the welcomes: a frame sent under an older one may never have been
   * read, which is how a job's log knows to send its last frames again.
   */
  public get generation(): number {
    return this.welcomes;
  }

  /** Called after every welcome, once the link is Lore's again. */
  public onWelcome(listener: () => void | Promise<void>): void {
    this.welcomeListeners.push(listener);
  }

  /**
   * Send a frame only while the link is open and welcomed, and say whether
   * it went: for frames their sender keeps and replays itself (a job's log),
   * which the link's own spool must not hold twice.
   */
  public sendLive(frame: MachineClientFrame): boolean {
    if (!this.connected || this.welcomedSocket !== this.socket) {
      return false;
    }
    this.socket?.send(JSON.stringify(frame));
    return true;
  }

  /**
   * Record a command's terminal ack as settled and send it: a redelivery of
   * that id then gets it again instead of running the command.
   */
  public settle(
    frame: Extract<MachineClientFrame, { type: "ack" }>,
    kind?: string,
  ): void {
    this.settled.set(frame.id, frame);
    this.trimSettled();
    this.logAck(frame, kind);
    this.send(frame);
  }

  /**
   * One line per ack sent (#Q5141): ids, status, step, and the reason of a
   * failure, never a payload. With Lore's own ack line, a command's id finds
   * its whole life on both sides.
   */
  protected logAck(
    frame: Extract<MachineClientFrame, { type: "ack" }>,
    kind?: string,
  ): void {
    const fields = {
      id: frame.id,
      ...(kind ? { kind } : {}),
      status: frame.status,
      ...(frame.step ? { step: frame.step } : {}),
      ...(frame.status === "failed" && frame.reason
        ? { reason: frame.reason }
        : {}),
    };
    if (frame.status === "failed") {
      this.log.warn("Command ack sent", fields);
    } else {
      this.log.info("Command ack sent", fields);
    }
  }

  /**
   * Send a frame now, or keep it for the next open. Stats are not kept.
   */
  public send(frame: MachineClientFrame): void {
    if (this.connected) {
      this.socket?.send(JSON.stringify(frame));
      return;
    }
    if (frame.type === "stats") {
      return;
    }
    this.spool.push(frame);
    if (this.spool.length > MachineLink.SPOOL_LIMIT) {
      this.spool.shift();
    }
  }

  /**
   * The machine API, with the bearer read per request.
   */
  public api(): RemoteVirtualClient<MachineApi> {
    const { url } = this.config.current.lore;
    if (!url) {
      throw new Error("lore:url is not set");
    }
    return this.links.client<MachineApi>({
      hostname: url,
      authorization: () => `Bearer ${this.config.current.lore.token ?? ""}`,
    });
  }

  protected async start(paths: BayPathSet): Promise<void> {
    this.paths = paths;
    this.stopped = false;
    const { url, token } = this.config.current.lore;
    if (!url || !token) {
      this.log.info("Not linked to Lore: lore:url or lore:token is not set");
      return;
    }
    if (token.startsWith(MACHINE_ENROLMENT_PREFIX)) {
      // An enrolment that fails is retried by the next start: the daemon
      // still runs its modules meanwhile.
      try {
        await this.enrol(url, token);
      } catch (error) {
        this.log.warn("Enrolment with Lore failed", { error });
        return;
      }
    }
    this.connect();
  }

  protected async enrol(url: string, enrolment: string): Promise<void> {
    if (!this.paths) return;
    const answer = await this.links
      .client<MachineApi>({
        hostname: url,
        authorization: `Bearer ${enrolment}`,
      })
      .machineEnrol({
        body: {
          version: this.info.version,
          platform: process.platform,
          arch: process.arch,
        },
      });
    // Written before anything else: a crash after this keeps the bearer,
    // and one before it enrols again with the same token.
    await this.config.set(this.paths.config, "lore:token", answer.token);
    await this.state.update((state) => {
      state.machineId = answer.machineId;
    });
    // Reloaded with the listener off: this is not a change to react to.
    this.stopped = true;
    await this.config.reload();
    this.stopped = false;
    this.log.info("Enrolled with Lore", { machineId: answer.machineId });
  }

  protected connect(): void {
    const { url, token } = this.config.current.lore;
    if (this.stopped || !url || !token) return;
    const target = `${url.replace(/^http/, "ws").replace(/\/$/, "")}${MACHINE_WS_PATH}`;
    this.target = target;
    // Bun's WebSocket takes headers, which the browser one does not.
    const socket = new WebSocket(target, {
      headers: { authorization: `Bearer ${token}` },
    } as unknown as string[]);
    this.socket = socket;

    socket.addEventListener("open", () => {
      this.attempts = 0;
      this.sayHello(socket);
      for (const frame of this.spool.splice(0)) {
        socket.send(JSON.stringify(frame));
      }
    });
    socket.addEventListener("message", (event) => {
      void this.receive(String(event.data));
    });
    socket.addEventListener("close", () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      void this.state.update((state) => {
        state.lore.connected = false;
      });
      this.reconnect();
    });
    socket.addEventListener("error", () => {
      // `close` follows and schedules the retry.
    });
  }

  protected reconnect(): void {
    if (this.stopped) return;
    const ceiling = Math.min(
      MachineLink.BACKOFF_MAX_MILLIS,
      MachineLink.BACKOFF_MIN_MILLIS * 2 ** this.attempts,
    );
    this.attempts += 1;
    const wait = ceiling / 2 + Math.random() * (ceiling / 2);
    this.log.debug("Lore link closed, retrying", { target: this.target, wait });
    this.retry = setTimeout(() => this.connect(), wait);
  }

  protected async receive(raw: string): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.log.warn("Lore sent a frame that is not JSON");
      return;
    }
    const frame = machineServerFrameSchema.safeParse(parsed);
    if (!frame.success) {
      this.log.warn("Lore sent a frame this Bay does not know", {
        type: (parsed as { type?: unknown })?.type,
      });
      return;
    }
    const message = frame.data;
    if (message.type === "welcome") {
      await this.state.update((state) => {
        state.machineId = message.machineId;
        state.lore.connected = true;
        state.lore.lastConnectedAt = new Date().toISOString();
      });
      await this.settleUpgrade();
      this.welcomes += 1;
      this.welcomedSocket = this.socket;
      for (const listener of this.welcomeListeners) {
        try {
          await listener();
        } catch (error) {
          this.log.warn("A welcome listener failed", { error });
        }
      }
      return;
    }
    if (message.type === "config") {
      await this.applyConfig(message);
      return;
    }
    await this.run(message);
  }

  protected async run(command: MachineCommandFrame): Promise<void> {
    const settled = this.settled.get(command.id);
    if (settled) {
      this.log.info("Command received again, its ack resent", {
        id: command.id,
        kind: command.kind,
      });
      this.send(settled);
      return;
    }
    if (this.running.has(command.id)) {
      return;
    }
    this.log.info("Command received", { id: command.id, kind: command.kind });
    const handler = this.handlers.get(command.kind);
    const ack: CommandContext["ack"] = (status, detail = {}) => {
      const frame: MachineClientFrame = {
        type: "ack",
        id: command.id,
        status,
        ...detail,
      };
      if (status !== "running") {
        this.settled.set(command.id, frame);
        this.trimSettled();
      }
      this.logAck(frame, command.kind);
      this.send(frame);
    };
    if (!handler) {
      ack("failed", { reason: `This Bay does not run "${command.kind}"` });
      return;
    }
    this.running.add(command.id);
    try {
      ack("running");
      const outcome = await handler(command, { api: this.api(), ack });
      if (outcome !== "deferred" && !this.settled.has(command.id)) {
        ack("done");
      }
    } catch (error) {
      ack("failed", {
        reason: (error instanceof Error ? error.message : String(error)).slice(
          0,
          2000,
        ),
      });
    } finally {
      this.running.delete(command.id);
    }
  }

  /**
   * Lore's config, written whole over everything but the machine's own
   * `lore` section, in one rename. A config the schema refuses leaves the
   * file as it was and is answered `refused`.
   */
  protected async applyConfig(frame: MachineConfigFrame): Promise<void> {
    if (!this.paths) return;
    try {
      const raw = await this.config.readRaw(this.paths.config);
      const next: JsonObject = {
        ...(frame.config as JsonObject),
        [MACHINE_LOCAL_CONFIG_SECTION]: raw[MACHINE_LOCAL_CONFIG_SECTION] ?? {},
      };
      keepMachineLocalKeys(raw, next);
      await this.config.replace(this.paths.config, next);
      await this.config.reload();
      await this.state.update((state) => {
        state.lore.configRevision = frame.revision;
        state.lore.lastConfigSyncAt = new Date().toISOString();
      });
      this.send({
        type: "config-ack",
        revision: frame.revision,
        status: "applied",
      });
    } catch (error) {
      this.send({
        type: "config-ack",
        revision: frame.revision,
        status: "refused",
        reason: (error instanceof Error ? error.message : String(error)).slice(
          0,
          2000,
        ),
      });
    }
  }

  /**
   * After an upgrade, the Bay that comes up says how it went: the one at the
   * target version acknowledges Lore's command, any other reports a failure.
   */
  protected async settleUpgrade(): Promise<void> {
    const upgrade = this.state.current.upgrade;
    if (!upgrade) return;
    const succeeded = upgrade.to === this.info.version;
    if (upgrade.commandId) {
      const frame: MachineClientFrame = succeeded
        ? { type: "ack", id: upgrade.commandId, status: "done" }
        : {
            type: "ack",
            id: upgrade.commandId,
            status: "failed",
            reason: `Bay ${this.info.version} came back instead of ${upgrade.to}`,
          };
      this.settled.set(upgrade.commandId, frame);
      this.logAck(frame, "upgrade");
      this.send(frame);
    }
    this.send({
      type: "event",
      id: crypto.randomUUID(),
      kind: succeeded ? "upgraded" : "upgrade-failed",
      at: new Date().toISOString(),
      data: { from: upgrade.from, to: upgrade.to, running: this.info.version },
    });
    await this.state.update((state) => {
      state.upgrade = undefined;
    });
  }

  /**
   * The hello on the open socket, which Lore answers with a welcome: the
   * modules it carries are the ones Lore records.
   */
  protected sayHello(socket = this.socket): void {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    this.helloModules = this.modules();
    socket.send(
      JSON.stringify({
        type: "hello",
        version: this.info.version,
        platform: process.platform,
        arch: process.arch,
        modules: this.helloModules,
        configRevision: this.state.current.lore.configRevision ?? 0,
      } satisfies MachineClientFrame),
    );
  }

  protected modules(): string[] {
    const config = this.config.current;
    return [
      ...(config.metrics.enabled ? ["metrics"] : []),
      ...(config.apps.enabled ? ["apps"] : []),
      ...(config.runners.enabled ? ["runners"] : []),
    ];
  }

  protected trimSettled(): void {
    while (this.settled.size > MachineLink.SPOOL_LIMIT) {
      const oldest = this.settled.keys().next().value;
      if (oldest === undefined) return;
      this.settled.delete(oldest);
    }
  }

  protected async restart(): Promise<void> {
    this.stop();
    if (this.paths) {
      await this.start(this.paths);
    }
  }

  protected stop(): void {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    const socket = this.socket;
    this.socket = undefined;
    socket?.close();
  }
}

/**
 * Keys a machine sets for itself and Lore's config never carries: who jobs
 * run as and the PATH `bay runners setup` recorded are facts of this host.
 * Kept as they are when Lore's config is written over the rest.
 */
export const MACHINE_LOCAL_KEYS: Array<[string, string]> = [
  ["runners", "user"],
  ["runners", "path"],
  ["runners", "workDir"],
];

export const keepMachineLocalKeys = (
  from: JsonObject,
  to: JsonObject,
): void => {
  for (const [section, key] of MACHINE_LOCAL_KEYS) {
    const value = (from[section] as JsonObject | undefined)?.[key];
    if (value === undefined) continue;
    const target = (to[section] ?? {}) as JsonObject;
    to[section] = { ...target, [key]: value };
  }
};
