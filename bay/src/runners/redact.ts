/**
 * Redacts one stream, write by write, holding back only an end that could
 * be the start of any secret. A job's agent account or CI secrets never
 * leave the host: its tools inherit the environment, so one `env` prints the
 * credential. The log (both streams, as spooled) and the reply, warning and
 * reason of the outcome pass through here, a value split across two writes
 * included.
 */
export class StreamRedactor {
  public static readonly REDACTED = "[redacted]";

  protected held = "";

  protected readonly secrets: string[];
  protected readonly maxLen: number;

  constructor(secret: string | string[]) {
    this.secrets = StreamRedactor.normalize(secret);
    this.maxLen = this.secrets.reduce((m, s) => Math.max(m, s.length), 0);
  }

  protected static normalize(secret?: string | string[]): string[] {
    if (!secret) return [];
    const list = Array.isArray(secret) ? secret : [secret];
    const unique = [...new Set(list.filter((s) => s.length > 0))];
    return unique.sort((a, b) => b.length - a.length);
  }

  public static redactString(text: string, secret?: string | string[]): string {
    const secrets = StreamRedactor.normalize(secret);
    if (secrets.length === 0) return text;
    let out = text;
    for (const s of secrets) {
      out = out.split(s).join(StreamRedactor.REDACTED);
    }
    return out;
  }

  public write(text: string): string {
    if (this.secrets.length === 0) return text;
    let combined = this.held + text;

    // Redact any full match first, UNLESS the matched slice reaching the end
    // of `combined` is itself a proper prefix of a longer secret (which may
    // still be completed by the next chunk).
    for (const s of this.secrets) {
      let idx = combined.indexOf(s);
      while (idx !== -1) {
        const tail = combined.slice(idx);
        const couldExtend =
          idx + s.length === combined.length &&
          this.secrets.some(
            (longer) => longer.length > tail.length && longer.startsWith(tail),
          );
        if (couldExtend) break;
        combined =
          combined.slice(0, idx) +
          StreamRedactor.REDACTED +
          combined.slice(idx + s.length);
        idx = combined.indexOf(s, idx + StreamRedactor.REDACTED.length);
      }
    }

    let keep = 0;
    const maxCheck = Math.min(this.maxLen - 1, combined.length);
    for (let k = maxCheck; k > 0; k--) {
      const suffix = combined.slice(combined.length - k);
      if (this.secrets.some((s) => s.length > k && s.startsWith(suffix))) {
        keep = k;
        break;
      }
    }
    this.held = combined.slice(combined.length - keep);
    return combined.slice(0, combined.length - keep);
  }

  public flush(): string {
    const out = StreamRedactor.redactString(this.held, this.secrets);
    this.held = "";
    return out;
  }
}
