import { AlephaError } from "alepha";

/**
 * Smart HTTP `git-receive-pack` framing inspector (#Q3932): reads the ref
 * commands, capabilities and push options preceding the packfile, leaving
 * the pack streamed directly to `git receive-pack`.
 */
export class GitReceivePack {
  public static readonly HEAD_LIMIT = 4 * 1024 * 1024;
  public static readonly ZERO = "0".repeat(40);

  /**
   * Parse ref commands, capabilities, and push options, returning a body
   * stream that replays the head before the remaining pack bytes.
   */
  public async inspect(
    body: ReadableStream<Uint8Array>,
    rewrite?: GitHeadRewrite,
  ): Promise<{
    commands: GitRefCommand[];
    capabilities: string[];
    pushOptions: string[];
    body: ReadableStream<Uint8Array>;
  }> {
    const reader = body.getReader();
    let buffer: Uint8Array = new Uint8Array(0);
    let parsed: ReturnType<GitReceivePack["parseHead"]>;
    for (;;) {
      parsed = this.parseHead(buffer);
      if (parsed.complete) break;
      if (buffer.length > GitReceivePack.HEAD_LIMIT) {
        await reader.cancel();
        throw new AlephaError("The push's ref commands are too long");
      }
      const { done, value } = await reader.read();
      if (done) {
        parsed = this.parseHead(buffer, true);
        break;
      }
      buffer = this.concat(buffer, value);
    }
    const rewritten = rewrite?.(parsed.commands, parsed.capabilities);
    if (!parsed.capabilities.includes("push-options") && !rewritten) {
      return {
        commands: parsed.commands,
        capabilities: parsed.capabilities,
        pushOptions: parsed.pushOptions,
        body: this.replay(buffer, reader),
      };
    }
    const forwarded = rewritten?.commands ?? parsed.commands;
    const capabilities = (
      rewritten?.capabilities ?? parsed.capabilities
    ).filter((it) => it !== "push-options");
    const head = this.concat(
      ...forwarded.map((command, index) =>
        this.pkt(
          `${command.oldId} ${command.newId} ${command.ref}${index === 0 ? `\0${capabilities.join(" ")}` : ""}\n`,
        ),
      ),
      this.flush(),
      buffer.slice(parsed.headEnd),
    );
    return {
      commands: parsed.commands,
      capabilities: parsed.capabilities.filter((it) => it !== "push-options"),
      pushOptions: parsed.pushOptions,
      body: this.replay(head, reader),
    };
  }

  /**
   * Ensure `push-options` is advertised in a `git-receive-pack` ref
   * advertisement so clients (such as `lore code import`) can send push
   * options that Lore strips before forwarding to `git receive-pack`.
   */
  public advertisePushOptions(
    advertisement: ReadableStream<Uint8Array>,
  ): ReadableStream<Uint8Array> {
    const reader = advertisement.getReader();
    const decoder = new TextDecoder();
    let buffer: Uint8Array = new Uint8Array(0);
    let done = false;
    let rewritten = false;
    return new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        if (rewritten) {
          const next = await reader.read();
          if (next.done) controller.close();
          else controller.enqueue(next.value);
          return;
        }
        for (;;) {
          const at = this.firstRefLine(buffer);
          if (at || done) {
            rewritten = true;
            if (!at) {
              if (buffer.length) controller.enqueue(buffer);
              controller.close();
              return;
            }
            const line = decoder.decode(buffer.slice(at.start + 4, at.end));
            const nul = line.indexOf("\0");
            let updated = line;
            if (nul !== -1) {
              const caps = line
                .slice(nul + 1)
                .replace(/\n$/, "")
                .split(" ");
              if (!caps.includes("push-options")) {
                updated = `${line.slice(0, nul + 1)}${[...caps.filter(Boolean), "push-options"].join(" ")}\n`;
              }
            }
            controller.enqueue(
              this.concat(
                buffer.slice(0, at.start),
                this.pkt(updated),
                buffer.slice(at.end),
              ),
            );
            return;
          }
          const next = await reader.read();
          if (next.done) done = true;
          else buffer = this.concat(buffer, next.value);
        }
      },
      cancel: (reason) => reader.cancel(reason),
    });
  }

  protected firstRefLine(
    buffer: Uint8Array,
  ): { start: number; end: number } | undefined {
    const decoder = new TextDecoder();
    let offset = 0;
    for (;;) {
      if (offset + 4 > buffer.length) return undefined;
      const length = Number.parseInt(
        decoder.decode(buffer.slice(offset, offset + 4)),
        16,
      );
      if (Number.isNaN(length)) return undefined;
      if (length === 0) {
        offset += 4;
        continue;
      }
      if (offset + length > buffer.length) return undefined;
      const payload = decoder.decode(buffer.slice(offset + 4, offset + length));
      if (payload.startsWith("# service=")) {
        offset += length;
        continue;
      }
      return { start: offset, end: offset + length };
    }
  }

  public refusal(
    commands: GitRefCommand[],
    capabilities: string[],
    reason: string,
  ): Uint8Array | undefined {
    if (
      !capabilities.includes("report-status") &&
      !capabilities.includes("report-status-v2")
    ) {
      return undefined;
    }
    return this.encodeReport(
      [
        "unpack ok",
        ...commands.map((command) => `ng ${command.ref} ${reason}`),
      ],
      capabilities,
    );
  }

  public encodeReport(
    lines: string[] | undefined,
    capabilities: string[],
    progress: Uint8Array[] = [],
  ): Uint8Array {
    const report = lines
      ? this.concat(...lines.map((line) => this.pkt(`${line}\n`)), this.flush())
      : new Uint8Array(0);
    if (
      !capabilities.includes("side-band-64k") &&
      !capabilities.includes("side-band")
    ) {
      return report;
    }
    const max = capabilities.includes("side-band-64k") ? 65515 : 995;
    const packets: Uint8Array[] = progress.map((payload) => this.pkt(payload));
    for (let i = 0; i < report.length; i += max) {
      packets.push(
        this.pkt(this.concat(new Uint8Array([1]), report.slice(i, i + max))),
      );
    }
    return this.concat(...packets, this.flush());
  }

  public decodeReport(
    response: Uint8Array,
    capabilities: string[],
  ): { lines: string[]; progress: Uint8Array[] } {
    const sideBand =
      capabilities.includes("side-band-64k") ||
      capabilities.includes("side-band");
    let report = response;
    const progress: Uint8Array[] = [];
    if (sideBand) {
      const band: Uint8Array[] = [];
      for (const payload of this.payloads(response)) {
        if (payload[0] === 1) band.push(payload.slice(1));
        else progress.push(payload);
      }
      report = this.concat(...band);
    }
    const decoder = new TextDecoder();
    const lines = [...this.payloads(report)].map((payload) =>
      decoder.decode(payload).replace(/\n$/, ""),
    );
    return { lines, progress };
  }

  public acceptedRefs(
    response: Uint8Array,
    capabilities: string[],
  ): Set<string> {
    const accepted = new Set<string>();
    for (const line of this.decodeReport(response, capabilities).lines) {
      if (line.startsWith("ok ")) accepted.add(line.slice(3).trim());
    }
    return accepted;
  }

  protected *payloads(bytes: Uint8Array): Generator<Uint8Array> {
    const decoder = new TextDecoder();
    let offset = 0;
    while (offset + 4 <= bytes.length) {
      const length = Number.parseInt(
        decoder.decode(bytes.slice(offset, offset + 4)),
        16,
      );
      if (Number.isNaN(length)) return;
      if (length < 4) {
        offset += 4;
        continue;
      }
      if (offset + length > bytes.length) return;
      yield bytes.slice(offset + 4, offset + length);
      offset += length;
    }
  }

  public pkt(payload: string | Uint8Array): Uint8Array {
    const bytes =
      typeof payload === "string" ? new TextEncoder().encode(payload) : payload;
    const length = new TextEncoder().encode(
      (bytes.length + 4).toString(16).padStart(4, "0"),
    );
    return this.concat(length, bytes);
  }

  public flush(): Uint8Array {
    return new TextEncoder().encode("0000");
  }

  protected parseHead(
    buffer: Uint8Array,
    ended = false,
  ): {
    complete: boolean;
    commands: GitRefCommand[];
    capabilities: string[];
    pushOptions: string[];
    headEnd: number;
  } {
    const decoder = new TextDecoder();
    const commands: GitRefCommand[] = [];
    const pushOptions: string[] = [];
    let capabilities: string[] = [];
    let offset = 0;
    let section: "commands" | "options" = "commands";
    for (;;) {
      if (offset + 4 > buffer.length) {
        return {
          complete: ended,
          commands,
          capabilities,
          pushOptions,
          headEnd: offset,
        };
      }
      const length = Number.parseInt(
        decoder.decode(buffer.slice(offset, offset + 4)),
        16,
      );
      if (Number.isNaN(length)) {
        return {
          complete: true,
          commands,
          capabilities,
          pushOptions,
          headEnd: offset,
        };
      }
      if (length === 0) {
        offset += 4;
        if (section === "commands" && capabilities.includes("push-options")) {
          section = "options";
          continue;
        }
        return {
          complete: true,
          commands,
          capabilities,
          pushOptions,
          headEnd: offset,
        };
      }
      if (offset + length > buffer.length) {
        return {
          complete: ended,
          commands,
          capabilities,
          pushOptions,
          headEnd: offset,
        };
      }
      const line = decoder
        .decode(buffer.slice(offset + 4, offset + length))
        .replace(/\n$/, "");
      offset += length;
      if (section === "options") {
        pushOptions.push(line);
        continue;
      }
      const [command, caps] = line.split("\0");
      if (caps !== undefined) capabilities = caps.trim().split(/\s+/);
      const [oldId, newId, ref] = (command ?? "").split(" ");
      if (oldId && newId && ref) {
        commands.push({ oldId, newId, ref });
      }
    }
  }

  protected replay(
    head: Uint8Array,
    reader: ReadableStreamDefaultReader<Uint8Array>,
  ): ReadableStream<Uint8Array> {
    let sent = head.length === 0;
    return new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        if (!sent) {
          sent = true;
          controller.enqueue(head);
          return;
        }
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      },
      cancel: (reason) => reader.cancel(reason),
    });
  }

  protected concat(...parts: Uint8Array[]): Uint8Array {
    const out = new Uint8Array(parts.reduce((sum, it) => sum + it.length, 0));
    let offset = 0;
    for (const part of parts) {
      out.set(part, offset);
      offset += part.length;
    }
    return out;
  }
}

export type GitHeadRewrite = (
  commands: GitRefCommand[],
  capabilities: string[],
) => { commands: GitRefCommand[]; capabilities: string[] } | undefined;

export interface GitRefCommand {
  oldId: string;
  newId: string;
  ref: string;
}
