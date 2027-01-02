import { createHash } from "node:crypto";

import {
  MACHINE_CONFIG_SECRET_KEYS,
  MACHINE_ENROLMENT_PREFIX,
  MACHINE_LOCAL_CONFIG_SECTION,
  MACHINE_WS_PATH,
  type MachineApi,
  type MachineClientFrame,
  type MachineCommandFrame,
  type MachineConfigFrame,
  machineServerFrameSchema,
} from "@lore/core/machine";
import { AlephaError, $hook, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { LinkProvider, type RemoteVirtualClient } from "alepha/server/links";

import { ConfigStore } from "../config/ConfigStore.ts";
import { StateStore } from "../config/StateStore.ts";
import { BayInfo } from "../core/BayInfo.ts";
import type { BayPathSet } from "../core/BayPaths.ts";
import { BayDaemon } from "../daemon/BayDaemon.ts";
import { Ledger } from "../daemon/Ledger.ts";
import {
  deletePath,
  getPath,
  type JsonObject,
  setPath,
} from "../helpers/colonPath.ts";
import { InstallLayout } from "../upgrade/InstallLayout.ts";

/**
 * What a command handler is given: the machine API, and the one way to say
 * where the command stands.
 */
export interface CommandContext {
  api: RemoteVirtualClient<MachineApi>;
  ack: (
    status: "running" | "done" | "failed",
    detail?: {
      step?: string;
      reason?: string;
      commit?: string;
      ref?: string;
    },
  ) => void;
}

/**
 * A handler resolves once the command is done, or with `"deferred"` when
 * another process acknowledges it (the Bay an upgrade hands over to).
 */
export interface HandleOptions {
  /**
   * Work an upgrade or a restart must not cut (a deploy, a backup, a
   * restore): the command holds the ledger from before its first ack, so
   * neither starts under it. One that arrives during either waits, unanswered,
   * and Lore sends it again to the Bay that comes up (#Q6586).
   */
  ledgered?: boolean;
}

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

  /** How often an open link pings Lore to detect a half-open socket. */
  public static readonly PING_INTERVAL_MILLIS = 30_000;
  /** How long to wait for a pong or frame after a ping before terminating. */
  public static readonly PONG_TIMEOUT_MILLIS = 15_000;

  /** Overridable in specs. */
  public pingIntervalMillis = MachineLink.PING_INTERVAL_MILLIS;
  public pongTimeoutMillis = MachineLink.PONG_TIMEOUT_MILLIS;

  protected readonly log = $logger();
  protected readonly daemon = $inject(BayDaemon);
  protected readonly config = $inject(ConfigStore);
  protected readonly state = $inject(StateStore);
  protected readonly info = $inject(BayInfo);
  protected readonly layout = $inject(InstallLayout);
  protected readonly links = $inject(LinkProvider);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly ledger = $inject(Ledger);
  protected readonly handlers = new Map<string, CommandHandler>();
  protected readonly ledgered = new Set<string>();
  protected readonly running = new Set<string>();
  protected readonly settled = new Map<string, MachineClientFrame>();
  protected readonly welcomeListeners: Array<() => void | Promise<void>> = [];
  protected welcomes = 0;
  protected welcomedSocket?: WebSocket;
  protected readonly spool: MachineClientFrame[] = [];
  protected paths?: BayPathSet;
  protected socket?: WebSocket;
  protected retry?: ReturnType<typeof setTimeout>;
  protected pingTimer?: ReturnType<typeof setInterval>;
  protected pongTimer?: ReturnType<typeof setTimeout>;
  protected attempts = 0;
  protected stopped = true;
  protected enrolling = false;
  protected target?: string;
  /** The modules the last hello carried. */
  protected helloModules?: string[];
  /** The config the last hello carried, as JSON. */
  protected helloConfig?: string;
  /** What `config.json` holds for Lore to copy, read at each change. */
  protected reported?: JsonObject;
  /** Counts the changes of `reported`, so a read begun before one is dropped. */
  protected reportedVersion = 0;
  /** Lore's configs being written, each of which says hello itself after. */
  protected applying = 0;
  /**
   * The welcome and config frames being handled, and the write a dropped
   * link makes: each writes the state file, so the link's stop waits for
   * them, and nothing writes under a data directory after the daemon said it
   * stopped. Commands and the welcome
   * listeners are not in it: each module stops its own.
   */
  protected handling = new Set<Promise<void>>();

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.daemon.register({
        name: "link",
        start: ({ paths }) => this.start(paths),
        stop: () => this.stopAndDrain(),
      });
      this.config.onChange((next, previous) => {
        if (this.stopped || this.enrolling) return;
        if (
          next.lore.url !== previous?.lore.url ||
          next.lore.token !== previous?.lore.token
        ) {
          void this.restart();
          return;
        }
        // A module turned on or off, or any key set, over an open link
        // (`bay set`): Lore knows the modules and its copy of the config from
        // the hello alone, and the inventory goes on its welcome, so say hello
        // again. Without it Lore never learns runners came on, and its next
        // push writes over what was set here (#Q5123).
        if (this.applying === 0) {
          void this.helloIfChanged();
        }
      });
    },
  });

  /**
   * Run `handler` for every command of `kind`.
   */
  public handle(
    kind: string,
    handler: CommandHandler,
    options: HandleOptions = {},
  ): void {
    if (this.handlers.has(kind)) {
      throw new AlephaError(`A handler for "${kind}" is registered twice`);
    }
    this.handlers.set(kind, handler);
    if (options.ledgered) this.ledgered.add(kind);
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
   * Send a frame now, or keep it for the next open. Stats and inventory are
   * not kept: a later reading replaces them, and welcome sends inventory.
   */
  public send(frame: MachineClientFrame): void {
    if (this.connected) {
      this.socket?.send(JSON.stringify(frame));
      return;
    }
    if (frame.type === "stats" || frame.type === "inventory") {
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
      throw new AlephaError("lore:url is not set");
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
    this.reported = await this.readReported();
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
    // The bearer is kept: a state that cannot be written stops nothing (#Q6926).
    await this.state.record((state) => {
      // Enrolled as another machine (a new row in Lore): the revisions of
      // the old one mean nothing there, and Lore takes this machine's config
      // as its copy only at the revision it holds.
      if (state.machineId !== answer.machineId) {
        state.lore.configRevision = 0;
        state.lore.config = undefined;
      }
      state.machineId = answer.machineId;
    });
    // Reloaded with the listener off: this is not a change to react to.
    this.enrolling = true;
    try {
      await this.config.reload();
    } finally {
      this.enrolling = false;
    }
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
      this.startHeartbeat(socket);
      this.sayHello(socket);
      for (const frame of this.spool.splice(0)) {
        socket.send(JSON.stringify(frame));
      }
    });
    socket.addEventListener("message", (event) => {
      this.clearPongTimer();
      this.track(this.receive(String(event.data)));
    });
    socket.addEventListener("pong" as keyof WebSocketEventMap, () => {
      this.clearPongTimer();
    });
    socket.addEventListener("close", () => {
      if (this.socket !== socket) return;
      this.stopHeartbeat();
      this.socket = undefined;
      this.track(
        this.state.record((state) => {
          state.lore.connected = false;
        }),
      );
      this.reconnect();
    });
    socket.addEventListener("error", () => {
      // `close` follows and schedules the retry.
    });
  }

  protected startHeartbeat(socket: WebSocket): void {
    this.stopHeartbeat();
    const sock = socket as WebSocket & {
      ping?: () => void;
      terminate?: () => void;
    };
    if (typeof sock.ping !== "function") return;
    this.pingTimer = setInterval(() => {
      if (this.socket !== socket || socket.readyState !== WebSocket.OPEN) {
        this.stopHeartbeat();
        return;
      }
      if (!this.pongTimer) {
        this.pongTimer = setTimeout(() => {
          this.pongTimer = undefined;
          if (this.socket !== socket) return;
          this.log.warn("Lore link missed heartbeat pong, reconnecting", {
            target: this.target,
          });
          if (typeof sock.terminate === "function") sock.terminate();
          else socket.close();
        }, this.pongTimeoutMillis);
      }
      try {
        sock.ping?.();
      } catch {
        // `close` follows and schedules the retry.
      }
    }, this.pingIntervalMillis);
  }

  protected clearPongTimer(): void {
    if (this.pongTimer) {
      clearTimeout(this.pongTimer);
      this.pongTimer = undefined;
    }
  }

  protected stopHeartbeat(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = undefined;
    }
    this.clearPongTimer();
  }

  /**
   * Keep a state write the stop must wait for, until it settles. Nobody else
   * awaits `work`: a rejection left unhandled would end Bay, and the apps it
   * serves with it (#Q6925).
   */
  protected track(work: Promise<void>): void {
    this.handling.add(work);
    void work
      .catch((error) => {
        this.log.warn("The Lore link could not finish what it was doing", {
          error,
        });
      })
      .finally(() => this.handling.delete(work));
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

  /**
   * Handle one frame. A command and the welcome listeners are started
   * without being awaited, so the promise this returns settles once the
   * frame's own writes are done, never at the end of a long command.
   */
  protected async receive(raw: string): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.log.warn("Lore sent a frame that is not JSON");
      return;
    }
    const frame = machineServerFrameSchema.safeParse(parsed);
    const refusal = (parsed as { error?: unknown } | null)?.error;
    if (!frame.success && typeof refusal === "string") {
      // Lore answers a frame it could not handle with `{ error }` and no
      // type: say what it refused, not that the answer is unknown (#Q5265).
      this.log.warn("Lore refused a frame this Bay sent", { error: refusal });
      return;
    }
    if (!frame.success) {
      this.log.warn("Lore sent a frame this Bay does not know", {
        type: (parsed as { type?: unknown })?.type,
      });
      return;
    }
    const message = frame.data;
    if (this.stopped && message.type !== "command") {
      // A welcome or a config read after the stop belongs to a link that is
      // closed: its state write would land after the stop. Lore says both
      // again on the next hello.
      return;
    }
    if (message.type === "welcome") {
      const another =
        this.state.current.machineId !== undefined &&
        this.state.current.machineId !== message.machineId;
      await this.state.record((state) => {
        if (another) {
          state.lore.configRevision = 0;
          state.lore.config = undefined;
        }
        state.machineId = message.machineId;
        state.lore.connected = true;
        state.lore.lastConnectedAt = this.dateTime.nowISOString();
      });
      if (another) {
        // The hello named the old machine's revision: say it again at 0.
        this.sayHello();
      }
      await this.settleUpgrade();
      await this.settleRestart();
      this.welcomes += 1;
      this.welcomedSocket = this.socket;
      // Not awaited: a listener may wait on the link for long (Runners drains
      // each lost job's log for up to 10 s), and the stop never waits on it.
      void this.welcomed();
      return;
    }
    if (message.type === "config") {
      await this.applyConfig(message);
      return;
    }
    void this.run(message);
  }

  /**
   * Run the welcome listeners, one after the other, in registration order.
   */
  protected async welcomed(): Promise<void> {
    for (const listener of this.welcomeListeners) {
      try {
        await listener();
      } catch (error) {
        this.log.warn("A welcome listener failed", { error });
      }
    }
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
    let release = () => {};
    try {
      if (this.ledgered.has(command.kind)) {
        release = await this.ledger.enter(`${command.kind} asked by Lore`);
      }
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
      release();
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
    this.applying += 1;
    try {
      const raw = await this.config.readRaw(this.paths.config);
      const next: JsonObject = {
        ...(frame.config as JsonObject),
        [MACHINE_LOCAL_CONFIG_SECTION]: raw[MACHINE_LOCAL_CONFIG_SECTION] ?? {},
      };
      MachineLink.keepMachineLocalKeys(raw, next);
      MachineLink.keepLocalSecrets(raw, next);
      const overridden = MachineLink.overriddenKeys(
        raw,
        next,
        this.state.current.lore.config,
      );
      await this.config.replace(this.paths.config, next);
      await this.config.reload();
      await this.state.record((state) => {
        state.lore.configRevision = frame.revision;
        state.lore.config = MachineLink.baselineOf(next);
        state.lore.lastConfigSyncAt = this.dateTime.nowISOString();
        // With the revision, never after it: a hello at this revision (a
        // reconnect, or a read below that fails) carrying the config before
        // it would have Lore take the old one as its copy (#Q6924).
        this.reported = MachineLink.reportedConfig(next);
        this.reportedVersion += 1;
      });
      this.send({
        type: "config-ack",
        revision: frame.revision,
        status: "applied",
      });
      if (overridden.dropped.length || overridden.replaced.length) {
        // Never silent: a key set here that Lore's config left out or set
        // otherwise is lost, and both this log and Lore's machine events say
        // which (a secret by its key, never its value).
        this.log.warn("Lore's config overrode keys set on this machine", {
          revision: frame.revision,
          ...overridden,
        });
        this.send({
          type: "event",
          id: crypto.randomUUID(),
          kind: "config.overridden",
          at: this.dateTime.nowISOString(),
          data: { revision: frame.revision, ...overridden },
        });
      }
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
    } finally {
      this.applying -= 1;
    }
    // The hello names the revision now applied, so Lore takes the config as
    // its copy rather than sending it again. After a refusal too: a key set
    // here meanwhile left its hello to this one.
    if (this.applying === 0) {
      await this.helloIfChanged();
    }
  }

  /**
   * After an upgrade, the Bay that comes up says how it went: the one at the
   * target version acknowledges Lore's command, any other reports a failure.
   * One whose version the links do not name says so in both (#Q6928): the Bay
   * it replaced could not move them, and left all the same.
   */
  protected async settleUpgrade(): Promise<void> {
    const upgrade = this.state.current.upgrade;
    if (!upgrade) return;
    const succeeded = upgrade.to === this.info.version;
    const warning =
      succeeded && this.paths
        ? await this.layout.unmoved(
            this.layout.resolve(this.paths.mode),
            this.info.version,
            this.info.pinnedBun,
          )
        : undefined;
    // Another welcome may have settled it during that read.
    if (this.state.current.upgrade !== upgrade) return;
    if (upgrade.commandId) {
      const frame: MachineClientFrame = succeeded
        ? {
            type: "ack",
            id: upgrade.commandId,
            status: "done",
            ...(warning ? { reason: warning.slice(0, 2000) } : {}),
          }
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
      at: this.dateTime.nowISOString(),
      data: {
        from: upgrade.from,
        to: upgrade.to,
        running: this.info.version,
        ...(succeeded ? {} : { step: upgrade.step ?? "handoff" }),
        ...(warning ? { warning } : {}),
      },
    });
    await this.state.record((state) => {
      state.upgrade = undefined;
    });
  }

  /**
   * After a restart Lore asked for (#Q5284), the Bay that comes up in a new
   * process acknowledges it. The process that asked never does: its
   * supervisor did not restart it, and it reports that itself.
   */
  protected async settleRestart(): Promise<void> {
    const restart = this.state.current.restart;
    if (!restart || restart.pid === process.pid) return;
    const frame: MachineClientFrame = {
      type: "ack",
      id: restart.commandId,
      status: "done",
    };
    this.settled.set(restart.commandId, frame);
    this.logAck(frame, "bay-restart");
    this.send(frame);
    await this.state.record((state) => {
      state.restart = undefined;
    });
  }

  /**
   * The hello on the open socket, which Lore answers with a welcome: the
   * modules it carries are the ones Lore records.
   */
  protected sayHello(socket = this.socket): void {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    this.helloModules = this.modules();
    this.helloConfig = JSON.stringify(this.reported ?? {});
    socket.send(
      JSON.stringify({
        type: "hello",
        version: this.info.version,
        platform: process.platform,
        arch: process.arch,
        modules: this.helloModules,
        configRevision: this.state.current.lore.configRevision ?? 0,
        ...(this.reported ? { config: this.reported } : {}),
      } satisfies MachineClientFrame),
    );
  }

  /**
   * Reads `config.json` again and says hello when its modules or what Lore
   * copies of it changed since the last one. A read that fails does not lose
   * the hello: it says what is already known, a push just applied or a module
   * turned on (#Q6924).
   */
  protected async helloIfChanged(): Promise<void> {
    this.reportedVersion += 1;
    const version = this.reportedVersion;
    let read = this.reported;
    try {
      read = await this.readReported();
    } catch (error) {
      this.log.warn("config.json could not be read for Lore", { error });
    }
    // A push being applied, or a later read, says hello itself: what this one
    // read may be older, and would be named with the newer revision.
    if (this.applying > 0 || version !== this.reportedVersion) return;
    this.reported = read;
    if (
      this.modules().join() !== this.helloModules?.join() ||
      JSON.stringify(this.reported ?? {}) !== this.helloConfig
    ) {
      this.sayHello();
    }
  }

  /**
   * What `config.json` holds, as Lore keeps its copy: as written (no
   * defaults filled in), without the machine's own `lore` section, the keys
   * that are facts of this host, and any secret.
   */
  protected async readReported(): Promise<JsonObject | undefined> {
    if (!this.paths) return undefined;
    return MachineLink.reportedConfig(
      await this.config.readRaw(this.paths.config),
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

  /**
   * Close the link, then wait for the welcome and config frames still being
   * handled, whose state writes would otherwise land after the stop.
   */
  protected async stopAndDrain(): Promise<void> {
    this.stop();
    while (this.handling.size > 0) {
      await Promise.allSettled(this.handling);
    }
  }

  protected stop(): void {
    this.stopped = true;
    this.stopHeartbeat();
    if (this.retry) clearTimeout(this.retry);
    this.retry = undefined;
    const socket = this.socket;
    this.socket = undefined;
    socket?.close();
  }

  /**
   * Keys a machine sets for itself and Lore's config never carries: who jobs
   * run as and the PATH `bay runners setup` recorded are facts of this host.
   * Kept as they are when Lore's config is written over the rest.
   */
  public static readonly MACHINE_LOCAL_KEYS: Array<[string, string]> = [
    ["runners", "user"],
    ["runners", "path"],
    ["runners", "workDir"],
  ];

  public static keepMachineLocalKeys(from: JsonObject, to: JsonObject): void {
    for (const [section, key] of MachineLink.MACHINE_LOCAL_KEYS) {
      const value = (from[section] as JsonObject | undefined)?.[key];
      if (value === undefined) continue;
      const target = (to[section] ?? {}) as JsonObject;
      to[section] = { ...target, [key]: value };
    }
  }

  /**
   * What Lore copies of a raw `config.json`: everything but the machine's own
   * `lore` section, the {@link MachineLink.MACHINE_LOCAL_KEYS} and the secrets.
   */
  public static reportedConfig(raw: JsonObject): JsonObject {
    let out = MachineLink.machineOwned(raw);
    for (const key of MACHINE_CONFIG_SECRET_KEYS) {
      out = deletePath(out, key);
    }
    return out;
  }

  /**
   * A secret the machine holds that Lore's config leaves out is kept: Lore
   * sends back every secret it holds, so one it leaves out was set here
   * (`bay set`), and Lore never had it to send.
   */
  public static keepLocalSecrets(from: JsonObject, to: JsonObject): void {
    for (const key of MACHINE_CONFIG_SECRET_KEYS) {
      const value = getPath(from, key);
      if (value === undefined || getPath(to, key) !== undefined) continue;
      Object.assign(to, setPath(to, key, value));
    }
  }

  /**
   * What a push is compared with later: the config as applied, without what
   * Lore never sends, each secret as a digest so `state.json` holds none.
   */
  public static baselineOf(config: JsonObject): JsonObject {
    const out = MachineLink.machineOwned(config);
    for (const key of MACHINE_CONFIG_SECRET_KEYS) {
      const value = getPath(out, key);
      if (typeof value !== "string") continue;
      Object.assign(
        out,
        setPath(
          out,
          key,
          `sha256:${createHash("sha256").update(value).digest("hex")}`,
        ),
      );
    }
    return out;
  }

  /**
   * The keys, as colon paths, that were changed on this machine since the
   * config Lore last sent (`base`) and that Lore's new one (`to`) drops or
   * sets otherwise. With no `base` (no push applied yet) every key the file
   * holds was set here. A key Lore itself changed since its last push is not
   * one: the machine still held Lore's value.
   */
  public static overriddenKeys(
    from: JsonObject,
    to: JsonObject,
    base?: JsonObject,
  ): { dropped: string[]; replaced: string[] } {
    const now = MachineLink.baselineOf(from);
    const next = MachineLink.baselineOf(to);
    const paths = new Set([
      ...MachineLink.leaves(now),
      ...(base ? MachineLink.leaves(base) : []),
    ]);
    const dropped: string[] = [];
    const replaced: string[] = [];
    for (const path of paths) {
      const here = getPath(now, path);
      const local = base
        ? !MachineLink.same(here, getPath(base, path))
        : here !== undefined;
      const pushed = getPath(next, path);
      if (!local || MachineLink.same(here, pushed)) continue;
      if (pushed === undefined) dropped.push(path);
      else replaced.push(path);
    }
    return { dropped, replaced };
  }

  protected static leaves(tree: JsonObject, path: string[] = []): string[] {
    return Object.entries(tree).flatMap(([key, value]) =>
      typeof value === "object" && value !== null && !Array.isArray(value)
        ? MachineLink.leaves(value as JsonObject, [...path, key])
        : [[...path, key].join(":")],
    );
  }

  protected static same(a: unknown, b: unknown): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  protected static machineOwned(raw: JsonObject): JsonObject {
    let out = structuredClone(raw);
    delete out[MACHINE_LOCAL_CONFIG_SECTION];
    for (const [section, key] of MachineLink.MACHINE_LOCAL_KEYS) {
      out = deletePath(out, `${section}:${key}`);
    }
    return out;
  }
}
