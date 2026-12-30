/**
 * What a job's silence is read from.
 */
export interface JobSilenceSource {
  status: string;
  startedAt?: string;
  /**
   * When the last line of its log arrived.
   */
  lastEventAt?: string;
  /**
   * How long its machine lets it write nothing, when the reader knows.
   */
  idle?: { seconds: number; windowSeconds: number; pokedAt?: string };
  /**
   * The window its prompt sets, for a job read without `idle`.
   */
  idleSeconds?: number;
}

/**
 * How long a running job has written nothing, and what its machine does next.
 */
export interface JobSilenceState {
  silentMs: number;
  /**
   * Its machine poked it, and nothing came since.
   */
  poked: boolean;
  /**
   * What is left before the machine pokes it. Absent once it did.
   */
  pokeInMs?: number;
  /**
   * What is left before the machine stops it, once it was poked.
   */
  stopInMs?: number;
}

/**
 * Reads the silence of a running agent job (#Q6544) as Bay's idle guard
 * counts it: a poke after the idle window, a stop when as long again (ten
 * minutes at most) brings nothing. Bay pokes a job once: a second silence is
 * stopped without one. Pure and browser-loadable.
 */
export class JobSilence {
  /**
   * The window of a job whose prompt sets none: Bay's own default.
   */
  public static readonly DEFAULT_SECONDS = 20 * 60;
  /**
   * The longest a job may stay silent after a poke.
   */
  public static readonly MAX_WINDOW_SECONDS = 10 * 60;

  public static windowSeconds(idleSeconds: number): number {
    return Math.min(idleSeconds, JobSilence.MAX_WINDOW_SECONDS);
  }

  /**
   * How long a silence is before it is worth a word: half the window, ten
   * minutes at most.
   */
  public static warnAfterMs(idleSeconds: number): number {
    return Math.min(idleSeconds / 2, 10 * 60) * 1000;
  }

  /**
   * The silence, or nothing while the job is not running or wrote lately.
   * `seenMs` is when the reader last saw it move, by another way than its log.
   */
  public static read(
    job: JobSilenceSource,
    nowMs: number,
    seenMs = 0,
  ): JobSilenceState | undefined {
    if (job.status !== "running") return undefined;
    const written = Date.parse(job.lastEventAt ?? job.startedAt ?? "");
    if (!Number.isFinite(written)) return undefined;
    const last = Math.max(written, seenMs);
    const seconds =
      job.idle?.seconds ?? job.idleSeconds ?? JobSilence.DEFAULT_SECONDS;
    const silentMs = nowMs - last;
    if (silentMs < JobSilence.warnAfterMs(seconds)) return undefined;
    if (!job.idle) return { silentMs, poked: false };

    const pokedMs = job.idle.pokedAt ? Date.parse(job.idle.pokedAt) : undefined;
    const poked = pokedMs !== undefined && pokedMs >= last;
    const pokeAt = last + seconds * 1000;
    if (pokedMs === undefined && pokeAt > nowMs) {
      return { silentMs, poked, pokeInMs: pokeAt - nowMs };
    }
    const stopAt = (poked ? pokedMs : pokeAt) + job.idle.windowSeconds * 1000;
    return { silentMs, poked, stopInMs: Math.max(0, stopAt - nowMs) };
  }
}
