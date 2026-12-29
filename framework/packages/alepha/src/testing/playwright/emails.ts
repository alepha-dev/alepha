import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import { AlephaError } from "alepha";

/**
 * A mail the app sent, as `LocalEmailProvider` wrote it.
 */
export interface E2eEmail {
  to: string;
  subject: string;
  /**
   * The HTML body.
   */
  body: string;
  text?: string;
  headers?: Record<string, string>;
  /**
   * When the file was written, in milliseconds.
   */
  receivedAt: number;
  /**
   * The verification code in it, when it has one.
   */
  code?: string;
  /**
   * The address of every link in the HTML body, in order.
   */
  links: string[];
}

export interface E2eEmailOptions {
  /**
   * The app's `DATA_DIR`. The one of the `alepha e2e` run by default, else
   * `node_modules/.alepha`.
   */
  dataDir?: string;
  /**
   * Only the mails received from this moment on, in milliseconds.
   */
  since?: number;
  /**
   * Only the mails whose subject contains this, or matches it.
   */
  subject?: string | RegExp;
  /**
   * Only the mails this returns `true` for.
   */
  match?: (email: E2eEmail) => boolean;
}

const decode = (html: string): string => html.replaceAll("&amp;", "&");

const codeOf = (body: string, text = ""): string | undefined => {
  const marked = /class="[^"]*\balepha-email-code\b[^"]*"[^>]*>\s*([^<\s]+)/;
  // Attributes hold numbers too: `#111827` is a colour.
  const visible = `${body.replace(/<style[\s\S]*?<\/style>|<[^>]*>/gi, " ")} ${text}`;
  return marked.exec(body)?.[1] ?? /\b\d{6}\b/.exec(visible)?.[0];
};

/**
 * The mails sent to an address, newest first.
 */
export const listEmails = async (
  to: string,
  options: E2eEmailOptions = {},
): Promise<E2eEmail[]> => {
  const dir = join(
    options.dataDir ?? process.env.E2E_DATA_DIR ?? "node_modules/.alepha",
    "emails",
  );
  const prefix = `${to.replace(/[^a-zA-Z0-9@.-]/g, "_")},`;
  const names = await readdir(dir).catch(() => [] as string[]);

  const emails: E2eEmail[] = [];
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith(".eml.json")) {
      continue;
    }
    const file = join(dir, name);
    try {
      const { subject, body, text, headers } = JSON.parse(
        await readFile(file, "utf8"),
      ) as Pick<E2eEmail, "subject" | "body" | "text" | "headers">;
      emails.push({
        to,
        subject,
        body,
        text,
        headers,
        // Not `sentAt`: an app may run on a clock of its own.
        receivedAt: (await stat(file)).mtimeMs,
        code: codeOf(body, text),
        links: Array.from(body.matchAll(/\bhref="([^"]*)"/gi), (it) =>
          decode(it[1]),
        ),
      });
    } catch {
      // Still being written.
    }
  }

  const { subject, match } = options;
  // A file's time comes from a clock a few milliseconds coarser.
  const since = (options.since ?? 0) - 20;
  return emails
    .filter(
      (email) =>
        email.receivedAt >= since &&
        (subject === undefined ||
          (typeof subject === "string"
            ? email.subject.includes(subject)
            : email.subject.search(subject) >= 0)) &&
        (match === undefined || match(email)),
    )
    .sort((a, b) => b.receivedAt - a.receivedAt);
};

/**
 * Wait for a mail to an address, and answer the newest.
 *
 * ```ts
 * const { code } = await waitForEmail("ada@example.com");
 * ```
 */
export const waitForEmail = async (
  to: string,
  options: E2eEmailOptions & {
    /**
     * @default 10_000
     */
    timeout?: number;
  } = {},
): Promise<E2eEmail> => {
  const timeout = options.timeout ?? 10_000;
  const deadline = performance.now() + timeout;
  while (true) {
    const [email] = await listEmails(to, options);
    if (email) {
      return email;
    }
    if (performance.now() >= deadline) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const others = await listEmails(to, { dataDir: options.dataDir });
  throw new AlephaError(
    `No such mail to ${to} after ${timeout} ms. ${
      others.length > 0
        ? `It received: ${others.map((it) => JSON.stringify(it.subject)).join(", ")}.`
        : "It received none."
    }`,
  );
};
