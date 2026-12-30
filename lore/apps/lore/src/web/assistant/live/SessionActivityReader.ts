import type { ChatMessageResource } from "@lore/chat/schemas";

export type SessionActivityKind = "thinking" | "commands" | "waiting";

export interface SessionActivityPart {
  kind: SessionActivityKind;
  ms: number;
}

/**
 * Where a session's time went (#Q6544).
 */
export interface SessionActivity {
  totalMs: number;
  totals: Record<SessionActivityKind, number>;
  /**
   * The same time in order, cut in at most `SLOTS` parts.
   */
  parts: SessionActivityPart[];
}

type AgentRun = NonNullable<ChatMessageResource["agentRun"]>;
type Span = [from: number, to: number];

/**
 * Splits a session's time between thinking, commands and waiting, from the
 * steps and the waits its answers store: a call in the foreground is a
 * command, a turn that ended on a background one waits, and so does a
 * question asked to a person. The rest is thinking.
 */
export class SessionActivityReader {
  /**
   * How finely the bar is cut: more parts than that are thinner than the gap
   * between two of them.
   */
  public static readonly SLOTS = 60;

  public static read(
    messages: ReadonlyArray<ChatMessageResource>,
    nowMs: number,
  ): SessionActivity | undefined {
    const parts = messages.flatMap((it) =>
      it.agentRun ? SessionActivityReader.partsOf(it.agentRun, nowMs) : [],
    );
    const totals = { thinking: 0, commands: 0, waiting: 0 };
    for (const part of parts) totals[part.kind] += part.ms;
    const totalMs = totals.thinking + totals.commands + totals.waiting;
    if (totalMs < 1000) return undefined;
    return {
      totalMs,
      totals,
      parts: SessionActivityReader.coarse(parts, totalMs),
    };
  }

  protected static partsOf(
    run: AgentRun,
    nowMs: number,
  ): SessionActivityPart[] {
    const from = Date.parse(run.startedAt ?? "");
    const open = run.status === "running" || run.status === "paused";
    const to = open ? nowMs : Date.parse(run.finishedAt ?? "");
    if (!(to > from)) return [];

    const waits: Span[] = (run.waits ?? []).map((it) => [
      Date.parse(it.from),
      it.to ? Date.parse(it.to) : to,
    ]);
    const commands: Span[] = [];
    for (const tool of run.tools ?? []) {
      if (tool.background || !tool.startedAt) continue;
      const start = Date.parse(tool.startedAt);
      const running = open && tool.state === "running";
      const span: Span = [start, running ? to : start + (tool.durationMs ?? 0)];
      // The call in flight of a paused answer is the question it asked.
      (running && run.status === "paused" ? waits : commands).push(span);
    }

    const cuts = [from, to, ...waits.flat(), ...commands.flat()]
      .filter((it) => it >= from && it <= to)
      .sort((a, b) => a - b);
    const within = (spans: Span[], at: number) =>
      spans.some((span) => span[0] <= at && at < span[1]);
    const parts: SessionActivityPart[] = [];
    for (let i = 1; i < cuts.length; i += 1) {
      const start = cuts[i - 1]!;
      SessionActivityReader.push(parts, {
        kind: within(waits, start)
          ? "waiting"
          : within(commands, start)
            ? "commands"
            : "thinking",
        ms: cuts[i]! - start,
      });
    }
    return parts;
  }

  /**
   * One slot of the bar for each equal share of the time, named by what took
   * most of it; neighbours of one kind are one part.
   */
  protected static coarse(
    parts: ReadonlyArray<SessionActivityPart>,
    totalMs: number,
  ): SessionActivityPart[] {
    const slot = totalMs / SessionActivityReader.SLOTS;
    const out: SessionActivityPart[] = [];
    let index = 0;
    let left = parts[0]?.ms ?? 0;
    for (let i = 0; i < SessionActivityReader.SLOTS; i += 1) {
      const inside = { thinking: 0, commands: 0, waiting: 0 };
      let need = slot;
      while (need > 0 && index < parts.length) {
        const part = parts[index]!;
        const taken = Math.min(need, left);
        inside[part.kind] += taken;
        need -= taken;
        left -= taken;
        if (left <= 0) {
          index += 1;
          left = parts[index]?.ms ?? 0;
        }
      }
      const kinds = Object.keys(inside) as SessionActivityKind[];
      SessionActivityReader.push(out, {
        kind: kinds.reduce((a, b) => (inside[b] > inside[a] ? b : a)),
        ms: slot,
      });
    }
    return out;
  }

  protected static push(
    parts: SessionActivityPart[],
    part: SessionActivityPart,
  ): void {
    if (part.ms <= 0) return;
    const last = parts.at(-1);
    if (last?.kind === part.kind) last.ms += part.ms;
    else parts.push({ ...part });
  }
}
