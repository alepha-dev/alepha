import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";
import { LocalEmailProvider } from "alepha/email";
import { FileSystemProvider, NodeFileSystemProvider } from "alepha/system";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { listEmails, waitForEmail } from "../emails.ts";

/**
 * The mails come from the provider an app under test writes them with, so a
 * change of its file format fails here.
 */
describe("the emails of an app under test", () => {
  let dataDir: string;
  let app: Alepha;

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "alepha-emails-spec-"));
    app = Alepha.create({ env: { DATA_DIR: dataDir } }).with({
      provide: FileSystemProvider,
      use: NodeFileSystemProvider,
    });
    app.inject(LocalEmailProvider);
    await app.start();
  });

  afterEach(async () => {
    await app.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const send = (to: string, subject: string, body = "", text?: string) =>
    app.inject(LocalEmailProvider).send({ to, subject, body, text });

  const age = async (subject: string, seconds: number) => {
    const dir = join(dataDir, "emails");
    for (const name of await readdir(dir)) {
      const at = new Date(performance.timeOrigin + performance.now());
      const [email] = await listEmails(name.split(",")[0], { dataDir });
      if (email.subject === subject) {
        at.setSeconds(at.getSeconds() - seconds);
        utimesSync(join(dir, name), at, at);
      }
    }
  };

  it("reads the newest mail to an address, and only to it", async () => {
    await send("ada@example.com", "Old");
    await age("Old", 60);
    await send("ada@example.com", "New", "<p>Hello</p>");
    await send("ada@example.com.au", "Another address");

    const mail = await waitForEmail("ada@example.com", { dataDir });

    expect(mail).toMatchObject({ subject: "New", body: "<p>Hello</p>" });
    expect(await listEmails("ada@example.com", { dataDir })).toHaveLength(2);
  });

  it("finds an address the provider writes with other characters", async () => {
    await send("ada+shop@example.com", "Hello");

    expect(
      (await waitForEmail("ada+shop@example.com", { dataDir })).subject,
    ).toBe("Hello");
  });

  it("reads the code and the links", async () => {
    await send(
      "ada@example.com",
      "Code",
      '<style>a{color:#222222}</style><p style="color: #111827">Yours: <span class="alepha-email-code" style="x"> AB12CD </span></p><a href="https://example.com/verify?a=1&amp;b=2">Verify</a>',
    );
    await send(
      "bob@example.com",
      "Code",
      '<p style="color: #111827">482913</p>',
    );
    await send("eve@example.com", "Text", "", "Your code is 771204.");
    await send("zoe@example.com", "None", '<p style="color: #111827">Hi</p>');

    const ada = await waitForEmail("ada@example.com", { dataDir });
    expect(ada.code).toBe("AB12CD");
    expect(ada.links).toEqual(["https://example.com/verify?a=1&b=2"]);
    const codeFor = async (to: string) =>
      (await waitForEmail(to, { dataDir })).code;
    expect(await codeFor("bob@example.com")).toBe("482913");
    expect(await codeFor("eve@example.com")).toBe("771204");
    expect(await codeFor("zoe@example.com")).toBeUndefined();
  });

  it("filters by subject, by time and by content", async () => {
    await send("ada@example.com", "Welcome", "first");
    await age("Welcome", 60);
    await send("ada@example.com", "Your sign-in code", "second");

    const list = (options: Parameters<typeof listEmails>[1]) =>
      listEmails("ada@example.com", { dataDir, ...options });

    expect(await list({ subject: "Welcome" })).toHaveLength(1);
    expect(await list({ subject: /SIGN-IN/i })).toHaveLength(1);
    expect(await list({ match: (it) => it.body === "first" })).toHaveLength(1);
    const [newest] = await list({});
    expect(await list({ since: newest.receivedAt })).toHaveLength(1);
    expect(await list({ since: newest.receivedAt + 5_000 })).toHaveLength(0);
  });

  it("waits for a mail that is not there yet, or not whole", async () => {
    writeFileSync(
      join(dataDir, "emails", "ada@example.com,2026,1.eml.json"),
      '{ "subject": "Half',
    );
    const waiting = waitForEmail("ada@example.com", { dataDir });
    setTimeout(() => void send("ada@example.com", "Late"), 150);

    expect((await waiting).subject).toBe("Late");
  });

  it("says what the address received instead", async () => {
    await send("ada@example.com", "Welcome");

    await expect(
      waitForEmail("ada@example.com", {
        dataDir,
        subject: "Invoice",
        timeout: 10,
      }),
    ).rejects.toThrow('It received: "Welcome".');
    await expect(
      waitForEmail("bob@example.com", { dataDir, timeout: 10 }),
    ).rejects.toThrow("It received none.");
  });
});
