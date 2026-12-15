import { $atom, $hook, $inject, $store, type Infer, z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { DataDirectory, FileSystemProvider } from "alepha/system";

import { EmailError } from "../errors/EmailError.ts";
import type {
  EmailProvider,
  EmailSendOptions,
  EmailSendResult,
} from "./EmailProvider.ts";

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Local email provider configuration atom
 */
export const localEmailOptions = $atom({
  name: "alepha.email.local.options",
  schema: z.object({
    directory: z
      .string()
      .describe(
        "Directory path where email files will be stored. Empty: <DataDirectory.root>/emails.",
      ),
  }),
  default: {
    directory: "",
  },
  serverOnly: true,
});

export type LocalEmailProviderOptions = Infer<typeof localEmailOptions.schema>;

declare module "alepha" {
  interface State {
    [localEmailOptions.key]: LocalEmailProviderOptions;
  }
}

// ---------------------------------------------------------------------------------------------------------------------

export class LocalEmailProvider implements EmailProvider {
  protected readonly log = $logger();
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly dataDir = $inject(DataDirectory);
  protected readonly options = $store(localEmailOptions);

  /**
   * Where email files are written: the configured directory, else
   * `<DATA_DIR>/emails` (`DataDirectory`).
   */
  public get directory(): string {
    return this.options.directory || this.dataDir.resolve("emails");
  }

  protected onStart = $hook({
    on: "start",
    handler: async () => {
      // Read once, inside the try: on a runtime with no local disk the getter
      // throws, and the catch must not read it again to log.
      let at: string | undefined;
      try {
        at = this.directory;
        await this.fs.mkdir(at, { recursive: true });
        this.log.info("Email directory OK", { at });
      } catch (error) {
        const message = `Failed to create email directory: ${error instanceof Error ? error.message : String(error)}`;
        this.log.error(message, { at });
        throw new EmailError(message, {
          cause: error instanceof Error ? error : undefined,
        });
      }
    },
  });

  public async send(options: EmailSendOptions): Promise<EmailSendResult> {
    const { to, subject, body, text, replyTo, headers, attachments } = options;

    this.log.debug("Sending email to local file", {
      to,
      subject,
      directory: this.directory,
    });

    // One id for the message, shared by every per-recipient file this call
    // writes, matching what a real transport reports for a multi-recipient
    // send.
    const messageId = crypto.randomUUID();

    try {
      const timestamp = this.dateTime.nowISOString().replace(/[:.]/g, "-");
      for (const recipient of Array.isArray(to) ? to : [to]) {
        const sanitizedEmail = recipient.replace(/[^a-zA-Z0-9@.-]/g, "_");
        // A fresh id per FILE: the timestamp is per millisecond and the
        // messageId is shared by every recipient of one call, so two mails in
        // one millisecond, or a recipient listed twice, used to share a name
        // and overwrite each other. The recipient stays the prefix, which is
        // how a reader finds someone's mail.
        const filename = `${sanitizedEmail},${timestamp},${crypto.randomUUID()}.eml.json`;
        const filepath = this.fs.join(this.directory, filename);

        const content = this.createEmailJson({
          to: recipient,
          subject,
          body,
          text,
          replyTo,
          headers,
          // Names and sizes, never the bytes. This file is for a human to
          // read in the dev outbox, and a base64'd PDF in it makes the whole
          // capture unreadable.
          attachments: attachments?.map((file) => ({
            filename: file.filename,
            contentType: file.contentType,
            bytes: file.content.length,
          })),
          messageId,
        });
        await this.fs.writeFile(filepath, JSON.stringify(content, null, 2));

        this.log.info("Email saved to local file", { filepath, to, subject });
      }
    } catch (error) {
      const message = `Failed to save email to local file: ${error instanceof Error ? error.message : String(error)}`;
      this.log.error(message, { to, subject, directory: this.directory });
      throw new EmailError(message, {
        cause: error instanceof Error ? error : undefined,
      });
    }

    return { messageId };
  }

  public createEmailJson(options: {
    to: string;
    subject: string;
    body: string;
    text?: string;
    replyTo?: string;
    headers?: Record<string, string>;
    attachments?: Array<{
      filename: string;
      contentType?: string;
      bytes: number;
    }>;
    messageId?: string;
  }): {
    to: string;
    subject: string;
    body: string;
    text?: string;
    replyTo?: string;
    headers?: Record<string, string>;
    attachments?: Array<{
      filename: string;
      contentType?: string;
      bytes: number;
    }>;
    messageId?: string;
    sentAt: string;
  } {
    return {
      to: options.to,
      subject: options.subject,
      body: options.body,
      text: options.text,
      replyTo: options.replyTo,
      headers: options.headers,
      attachments: options.attachments,
      messageId: options.messageId,
      sentAt: this.dateTime.nowISOString(),
    };
  }
}
