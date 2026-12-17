/**
 * Redacts one stream, write by write, holding back only an end that could
 * be the start of the secret. A job's agent account never leaves the host:
 * its tools inherit the environment, so one `env` prints the credential. The
 * log (both streams, as spooled) and the reply, warning and reason of the
 * outcome pass through here, a value split across two writes included.
 */
export class StreamRedactor {
  public static readonly REDACTED = "[redacted]";

  protected held = "";

  protected readonly secret: string;

  constructor(secret: string) {
    this.secret = secret;
  }

  public static redactString(text: string, secret?: string): string {
    return secret ? text.split(secret).join(StreamRedactor.REDACTED) : text;
  }

  public write(text: string): string {
    let buffer = (this.held + text)
      .split(this.secret)
      .join(StreamRedactor.REDACTED);
    let keep = 0;
    for (let k = Math.min(this.secret.length - 1, buffer.length); k > 0; k--) {
      if (this.secret.startsWith(buffer.slice(buffer.length - k))) {
        keep = k;
        break;
      }
    }
    this.held = buffer.slice(buffer.length - keep);
    buffer = buffer.slice(0, buffer.length - keep);
    return buffer;
  }

  public flush(): string {
    const out = this.held;
    this.held = "";
    return out;
  }
}
