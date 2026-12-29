import { md5 } from "@noble/hashes/legacy.js";
import { AlephaError } from "alepha";

import type {
  CloudflareD1,
  CloudflareD1Export,
  CloudflareD1Import,
  CloudflareD1ImportNote,
  CloudflareD1QueryResult,
  CloudflareHyperdrive,
  CloudflareKV,
  CloudflareQueue,
  CloudflareQueueConsumer,
  CloudflareR2,
  CloudflareR2Token,
  CloudflareWorker,
} from "../schemas/cloudflare.ts";
import { CloudflareApiClient } from "./CloudflareApiClient.ts";
import { PostgresUrlReader } from "./PostgresUrlReader.ts";

/**
 * Creating the resources a Worker binds, from inside a Worker.
 *
 * ## ⚠️ The credential is a constructor argument
 *
 * Two reasons, and the second is a security one rather than a layering one.
 *
 * Reading a token from wrangler means `ShellProvider`, which reaches
 * `node:child_process`; such a client could never enter a Worker bundle.
 *
 * And an account id that fell back to `process.env.CLOUDFLARE_ACCOUNT_ID`
 * would read, inside Lore's Worker, **Lore's own account**, set for Analytics
 * Engine. (The deleted `CloudflareApi` did both; the CLI's environment
 * fallback now lives in `CloudflareCredentialSource`, outside this class.) A provisioning client that resolved its account that way would create
 * a user's D1 database in the operator's account and bill it to them. So the
 * token and the account id are constructor arguments, from the host row, and
 * nothing here reads the environment. Same contract as
 * `CloudflareDeployClient`, which is the class this one stands beside.
 *
 * ## Raw `fetch` rather than the SDK
 *
 * The deploy client uses the `cloudflare` SDK for most of its calls.
 * Provisioning is plain JSON, so the SDK would buy nothing and cost the
 * `D1`, `KV`, `R2` and `Queues` resource trees in Lore's bundle.
 *
 * ## One client for both callers (#Q2613)
 *
 * The CLI's `CloudflareAdapter` provisions, inspects and tears down through
 * this class too, with the credential `CloudflareCredentialSource` resolved:
 * the R2 token a teardown mints and the plain bucket delete are here for it.
 * Lore calls neither.
 *
 * ## It is also the migration transport
 *
 * `d1Query`, `d1Import` and `resolveD1Id` satisfy `D1MigrationTransport`, so
 * the migrate step of a deploy, Lore's or the CLI's, runs through this client.
 * ⚠️ The two D1 methods are **not** interchangeable:
 * see `D1MigrationsService` for what `/query` does to a table rebuild, measured.
 */
export class CloudflareProvisionClient {
  protected static readonly BASE = CloudflareApiClient.BASE_URL;

  /**
   * How many variants of a migration {@link d1Import} tries past the SQL
   * itself: one per failed deploy of it, which is a migration to fix long
   * before the chain runs out.
   */
  protected static readonly IMPORT_RETRIES = 20;

  /**
   * Wall-clock ceiling for polling a single D1 import (#Q5642).
   *
   * D1 holds each poll open, so a poll-count cap alone has no time bound;
   * 5 minutes stays well under a 15-minute deploy follow.
   */
  protected static readonly IMPORT_POLL_TIMEOUT_MS = 5 * 60 * 1000;

  /**
   * How many times a request is tried in all when the network fails it
   * (#Q6217): waits of 1, 2 and 4 seconds between the tries.
   */
  protected static readonly MAX_ATTEMPTS = 4;

  /**
   * The errors of a connection that never opened: nothing was sent, so any
   * method is safe to try again.
   */
  protected static readonly UNSENT_CODES: ReadonlySet<string> = new Set([
    "EAI_AGAIN",
    "ENOTFOUND",
    "ECONNREFUSED",
    "UND_ERR_CONNECT_TIMEOUT",
  ]);

  /**
   * The errors of a connection lost once open: Cloudflare may have acted on
   * the request, so only a read is safe to try again.
   */
  protected static readonly LOST_CODES: ReadonlySet<string> = new Set([
    "ECONNRESET",
    "ETIMEDOUT",
    "EPIPE",
    "UND_ERR_SOCKET",
    "UND_ERR_HEADERS_TIMEOUT",
    "UND_ERR_BODY_TIMEOUT",
  ]);

  protected readonly apiToken: string;
  protected readonly accountId: string;
  protected readonly jurisdiction?: "eu" | "us" | "fedramp";
  protected readonly baseURL: string;

  constructor(options: {
    apiToken: string;
    accountId: string;
    jurisdiction?: "eu" | "us" | "fedramp";
    baseURL?: string;
  }) {
    CloudflareApiClient.assertCredentials(options, {
      token:
        "Provisioning needs an API token from the host. Nothing here falls back to the environment: that would create resources in the operator's own account.",
      account:
        "Provisioning needs the host's account id. Nothing here falls back to the environment.",
    });
    this.apiToken = options.apiToken;
    this.accountId = options.accountId;
    this.jurisdiction = options.jurisdiction;
    this.baseURL = options.baseURL ?? CloudflareProvisionClient.BASE;
  }

  // -------------------------------------------------------------------------
  // D1
  // -------------------------------------------------------------------------

  public async listD1(): Promise<CloudflareD1[]> {
    return await this.paginate<CloudflareD1>(
      `/accounts/${this.accountId}/d1/database`,
    );
  }

  /**
   * The database of that name, creating it if the account has none.
   *
   * ⚠️ Idempotent on purpose. A deploy runs `provision` every time, and a
   * second `up` against the same environment must find the database it made
   * rather than refuse or make a second one.
   *
   * `locationHint` is the `primary_location_hint` a NEW database is created
   * with. Both adapters pass `"weur"`: without a hint Cloudflare places it
   * near the request, and Lore sends that request from whichever colo its
   * Worker runs in (#Q2954).
   */
  public async ensureD1(
    name: string,
    options: { locationHint?: string; knownId?: string } = {},
  ): Promise<CloudflareD1> {
    // ⚠️ The id a previous deploy recorded, checked by id (#Q3386): one GET
    // instead of a listing that pages 100 at a time, which on an account
    // holding a database per tenant is several calls. Only a hint: a database
    // deleted since, or renamed, falls through to the listing and is
    // recreated when it is not there.
    if (options.knownId) {
      const known = await this.getD1(options.knownId);
      if (known?.name === name) {
        return known;
      }
    }
    const existing = (await this.listD1()).find((it) => it.name === name);
    if (existing) {
      return existing;
    }
    // ⚠️ `jurisdiction` and `primary_location_hint` are mutually exclusive:
    // the API silently ignores the hint when a jurisdiction is set, which
    // reads as the hint being honoured.
    const body: Record<string, unknown> = { name };
    if (this.jurisdiction) {
      body.jurisdiction = this.jurisdiction;
    } else if (options.locationHint) {
      body.primary_location_hint = options.locationHint;
    }
    return await this.fetch<CloudflareD1>(
      `/accounts/${this.accountId}/d1/database`,
      { method: "POST", body },
    );
  }

  /**
   * One database by id, or `undefined` when the account has none by that id.
   */
  public async getD1(uuid: string): Promise<CloudflareD1 | undefined> {
    return await this.fetch<CloudflareD1 | undefined>(
      `/accounts/${this.accountId}/d1/database/${encodeURIComponent(uuid)}`,
      { missing: "undefined" },
    );
  }

  public async resolveD1Id(name: string): Promise<string> {
    const found = (await this.listD1()).find((it) => it.name === name);
    if (!found) {
      const known = (await this.listD1()).map((it) => it.name).sort();
      throw new AlephaError(
        `No D1 database named '${name}' in this account.` +
          (known.length > 0 ? ` Found: ${known.join(", ")}.` : ""),
      );
    }
    return found.uuid;
  }

  /**
   * ⚠️ For the bookkeeping statements only. A migration FILE goes through
   * {@link d1Import}: this endpoint voids `PRAGMA foreign_keys=OFF`, measured
   * 0 of 5 child rows surviving a table rebuild against 5 of 5.
   */
  public async d1Query(
    databaseId: string,
    sql: string,
  ): Promise<CloudflareD1QueryResult[]> {
    return await this.fetch<CloudflareD1QueryResult[]>(
      `/accounts/${this.accountId}/d1/database/${databaseId}/query`,
      { method: "POST", body: { sql } },
    );
  }

  /**
   * `wrangler d1 execute --remote --file`, which is the only transport that
   * honours a table rebuild's pragma.
   *
   * `init` answers one of two shapes, and only the first one is ingested:
   *
   * - an `upload_url` and a `filename`: D1 has no file of that md5 yet, so the
   *   bytes are uploaded and then ingested under that filename;
   * - neither: D1 already holds a file of that md5, and the answer is the
   *   state of its import (`active`, `complete` or `error`), polled from its
   *   bookmark as wrangler does ("File already uploaded. Processing.").
   *
   * ⚠️ An `ingest` is never sent without a filename (#Q4803): D1 refuses it as
   * "Invalid property: filename => Required", which hid the real failure of
   * the import before it.
   *
   * ## A retry re-runs a failed import (#Q4804)
   *
   * D1 keeps a failed import under its md5 too, so a retry of the same SQL
   * found it again and could only report the old failure: no retry could
   * ever run the file. So the file is tried as a chain of variants: the SQL
   * itself, then the SQL with a trailing `-- alepha-import retry <n>`
   * comment, each a new md5. Each is asked in turn: a stored failure moves on
   * to the next, a stored completion is applied (never run twice), and the
   * first one D1 does not hold is uploaded and run. The suffixes are fixed
   * rather than random, so a later deploy walks the same chain and finds a
   * variant that completed again rather than running it a second time.
   *
   * ⚠️ A stored `complete` is not proof the database holds the file today
   * (#Q4805): after a time-travel restore to before it, D1 still answers it.
   * `D1MigrationsService` imports each file WITH its `d1_migrations` row and
   * reads the row back, so a stale answer is caught there and the file run
   * again under a salt of its own.
   */
  public async d1Import(
    databaseId: string,
    sql: string,
    options: { name?: string; maxPollMs?: number; now?: () => number } = {},
  ): Promise<void> {
    const path = `/accounts/${this.accountId}/d1/database/${databaseId}/import`;
    const base = sql.endsWith("\n") ? sql : `${sql}\n`;
    const earlier: string[] = [];

    for (
      let retry = 0;
      retry <= CloudflareProvisionClient.IMPORT_RETRIES;
      retry++
    ) {
      const variant =
        retry === 0 ? sql : `${base}-- alepha-import retry ${retry}\n`;
      const stored = await this.importOnce(path, variant, earlier, options);
      if (!stored) {
        return;
      }
      earlier.push(this.importReason(stored));
    }

    const label = options.name ? `'${options.name}'` : "this migration";
    throw new AlephaError(
      `D1 holds ${earlier.length} failed imports of ${label} and no attempt left: ${earlier.at(-1)}.`,
    );
  }

  /**
   * One `init`, then the upload, `ingest` and polls it calls for. Answers
   * `undefined` once the import is applied, and the stored answer when `init`
   * found an import of the same md5 that had already failed, for the caller
   * to try the next variant. A failure of this run throws, naming the
   * `earlier` attempts' reasons too.
   */
  protected async importOnce(
    path: string,
    sql: string,
    earlier: string[] = [],
    options: { name?: string; maxPollMs?: number; now?: () => number } = {},
  ): Promise<CloudflareD1Import | undefined> {
    const bytes = new TextEncoder().encode(sql);
    const etag = this.hex(md5(bytes));

    let answer = await this.importStep(path, { action: "init", etag });

    if (!answer.upload_url && this.importFailed(answer)) {
      return answer;
    }

    if (answer.upload_url) {
      if (!answer.filename) {
        throw new AlephaError(
          "D1 answered an upload URL for the migration but no filename to ingest it under.",
        );
      }
      const uploadUrl = answer.upload_url;
      const uploaded = await this.withRetry("PUT", "the migration upload", () =>
        globalThis.fetch(uploadUrl, {
          method: "PUT",
          body: bytes as unknown as BodyInit,
        }),
      );
      if (!uploaded.ok) {
        throw new AlephaError(
          `D1 refused the migration upload (HTTP ${uploaded.status}).`,
        );
      }
      if (uploaded.headers.get("etag")?.replace(/^"|"$/g, "") !== etag) {
        throw new AlephaError(
          "The migration did not upload intact: D1's checksum does not match the file's.",
        );
      }
      answer = await this.importStep(path, {
        action: "ingest",
        filename: answer.filename,
        etag,
      });
    }

    await this.pollImport(path, answer, earlier, options);
    return undefined;
  }

  /**
   * One call of the import flow, keeping the envelope's `messages`, where D1
   * may put the reason of a failure.
   */
  protected async importStep(
    path: string,
    body: Record<string, unknown>,
  ): Promise<CloudflareD1Import> {
    const { result, messages } = await this.fetchEnvelope<
      CloudflareD1Import | undefined
    >(path, { method: "POST", body });
    const answer = { ...result };
    if (messages.length > 0) {
      answer.messages = [...(answer.messages ?? []), ...messages];
    }
    return answer;
  }

  /**
   * Whether an answer says the import failed: `error`, or `success: false`
   * on the answer or on its `result`, whatever the status says. Wrangler
   * throws on `success: false` before it reads the status.
   */
  protected importFailed(answer: CloudflareD1Import): boolean {
    return (
      answer.status === "error" ||
      answer.success === false ||
      answer.result?.success === false
    );
  }

  /**
   * Polls an import from `answer` to its end: `complete` returns, `error`
   * throws with D1's reason, anything else is polled from its bookmark up to
   * a wall-clock ceiling ({@link IMPORT_POLL_TIMEOUT_MS}, #Q5642) and a
   * 120-poll cap.
   */
  protected async pollImport(
    path: string,
    first: CloudflareD1Import,
    earlier: string[] = [],
    options: { name?: string; maxPollMs?: number; now?: () => number } = {},
  ): Promise<void> {
    const now = options.now ?? (() => performance.now());
    const startedAt = now();
    const maxPollMs =
      options.maxPollMs ?? CloudflareProvisionClient.IMPORT_POLL_TIMEOUT_MS;
    const label = options.name ? `'${options.name}'` : "the migration";
    let answer = first;
    for (let attempt = 0; attempt < 120; attempt++) {
      if (this.importFailed(answer)) {
        const before =
          earlier.length > 0
            ? ` (an earlier attempt failed with: ${earlier.join("; ")})`
            : "";
        throw new AlephaError(
          `D1 could not apply ${label}: ${this.importReason(answer)}${before}.`,
        );
      }
      if (answer.status === "complete") {
        return;
      }
      if (!answer.at_bookmark) {
        throw new AlephaError(
          `D1 answered the import of ${label} with status '${answer.status ?? "none"}' and no bookmark to poll: ${this.importReason(answer)}.`,
        );
      }
      const elapsed = now() - startedAt;
      if (elapsed >= maxPollMs) {
        throw new AlephaError(
          `D1 did not finish applying ${label} within ${Math.round(elapsed / 1000)}s (${attempt} poll(s); last status '${answer.status ?? "none"}': ${this.importReason(answer)}).`,
        );
      }
      answer = await this.importStep(path, {
        action: "poll",
        current_bookmark: answer.at_bookmark,
      });
    }

    throw new AlephaError(
      `D1 was still applying ${label} after 120 polls (last status '${answer.status ?? "none"}': ${this.importReason(answer)}). It rolls back on failure, so this is safe to retry.`,
    );
  }

  /**
   * Why an import failed, in D1's words. Wrangler reads `error`; `errors` and
   * `result.error` carry it on some answers, as strings or as `{ message }`.
   * `messages` (the answer's and the envelope's) are read only when none of
   * those say anything: on a poll they are progress lines.
   */
  protected importReason(answer: CloudflareD1Import): string {
    const text = (notes: Array<CloudflareD1ImportNote | undefined>) => [
      ...new Set(
        notes
          .map((it) => (typeof it === "string" ? it : it?.message))
          .filter((it): it is string => typeof it === "string" && it !== ""),
      ),
    ];
    const reasons = text([
      answer.error,
      answer.result?.error,
      ...(answer.errors ?? []),
    ]);
    const parts = reasons.length > 0 ? reasons : text(answer.messages ?? []);
    return parts.join("; ") || "no reason given";
  }

  /**
   * `wrangler d1 export --remote`: the whole database as a SQL dump.
   *
   * D1 builds the dump server side and answers `active` with a bookmark until
   * it is done; each poll sends the last bookmark back and is held open by
   * D1, so no delay is needed between them (wrangler waits for none either).
   * `complete` carries a signed URL, valid for an hour, that the dump is
   * downloaded from without the API token.
   */
  public async d1Export(databaseId: string): Promise<Uint8Array> {
    const path = `/accounts/${this.accountId}/d1/database/${databaseId}/export`;

    let bookmark: string | undefined;
    for (let attempt = 0; attempt < 300; attempt++) {
      const answer = await this.fetch<CloudflareD1Export>(path, {
        method: "POST",
        body: { output_format: "polling", current_bookmark: bookmark },
      });

      if (answer.status === "error") {
        throw new AlephaError(
          `D1 could not export the database: ${answer.error || (answer.messages ?? []).join("; ") || "no reason given"}.`,
        );
      }

      if (answer.status === "complete") {
        const url = answer.result?.signed_url;
        if (!url) {
          throw new AlephaError(
            "D1 finished the export but answered no download URL.",
          );
        }
        return await this.withRetry("GET", "the export download", async () => {
          const download = await globalThis.fetch(url);
          if (!download.ok) {
            throw new AlephaError(
              `The D1 export did not download (HTTP ${download.status}).`,
            );
          }
          return new Uint8Array(await download.arrayBuffer());
        });
      }

      bookmark = answer.at_bookmark;
    }

    throw new AlephaError(
      "D1 was still building the export after 300 polls. Nothing was changed; retry it.",
    );
  }

  // -------------------------------------------------------------------------
  // R2, KV, queues
  // -------------------------------------------------------------------------

  /**
   * Every bucket of the account.
   *
   * ⚠️ Cursor-paged, at 1000 a page. The API answers 20 by default, so an
   * account with more buckets than that made `ensureR2` miss one it already
   * had and try to create it again.
   */
  public async listR2(): Promise<CloudflareR2[]> {
    const all: CloudflareR2[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const answer = await this.fetch<{
        buckets?: CloudflareR2[];
        cursor?: string;
      }>(`/accounts/${this.accountId}/r2/buckets`, {
        query: cursor ? { per_page: "1000", cursor } : { per_page: "1000" },
      });
      all.push(...(answer.buckets ?? []));
      cursor = answer.cursor || undefined;
      if (!cursor || (answer.buckets ?? []).length === 0) {
        break;
      }
    }
    return all;
  }

  /**
   * `locationHint` places a NEW bucket, as it does a D1 database: without one
   * Cloudflare picks the region nearest the request, which put a French app's
   * bucket in WNAM (#Q2954). A location is fixed at creation, so an existing
   * bucket keeps its own. Under a jurisdiction the `cf-r2-jurisdiction` header
   * decides placement and the hint is not sent.
   */
  public async ensureR2(
    name: string,
    options: { locationHint?: string } = {},
  ): Promise<void> {
    // ⚠️ By name, one GET (#Q3386): a bucket's name is its id, so there is
    // nothing to list. The listing pages 1,000 at a time and was a call on
    // every deploy.
    const existing = await this.fetch<unknown>(
      `/accounts/${this.accountId}/r2/buckets/${encodeURIComponent(name)}`,
      { missing: "undefined" },
    );
    if (existing !== undefined) {
      return;
    }
    const body: Record<string, unknown> = { name };
    if (!this.jurisdiction && options.locationHint) {
      body.locationHint = options.locationHint;
    }
    await this.fetch(`/accounts/${this.accountId}/r2/buckets`, {
      method: "POST",
      body,
    });
  }

  public async listKV(): Promise<CloudflareKV[]> {
    return await this.paginate<CloudflareKV>(
      `/accounts/${this.accountId}/storage/kv/namespaces`,
    );
  }

  public async ensureKV(
    title: string,
    options: { knownId?: string } = {},
  ): Promise<CloudflareKV> {
    // The id a previous deploy recorded, checked by id, as for D1 (#Q3386).
    if (options.knownId) {
      const known = await this.fetch<CloudflareKV | undefined>(
        `/accounts/${this.accountId}/storage/kv/namespaces/${encodeURIComponent(options.knownId)}`,
        { missing: "undefined" },
      );
      if (known?.title === title) {
        return known;
      }
    }
    const existing = (await this.listKV()).find((it) => it.title === title);
    if (existing) {
      return existing;
    }
    return await this.fetch<CloudflareKV>(
      `/accounts/${this.accountId}/storage/kv/namespaces`,
      {
        method: "POST",
        // Set at creation only: Cloudflare cannot add or change it later.
        body: {
          title,
          ...(this.jurisdiction ? { jurisdiction: this.jurisdiction } : {}),
        },
      },
    );
  }

  public async listQueues(): Promise<CloudflareQueue[]> {
    return await this.paginate<CloudflareQueue>(
      `/accounts/${this.accountId}/queues`,
    );
  }

  public async ensureQueue(name: string): Promise<CloudflareQueue> {
    const existing = (await this.listQueues()).find(
      (it) => it.queue_name === name,
    );
    if (existing) {
      return existing;
    }
    return await this.fetch<CloudflareQueue>(
      `/accounts/${this.accountId}/queues`,
      {
        method: "POST",
        // Set at creation only. A dead-letter queue must share its source's
        // jurisdiction, and goes through here too, so it gets the same.
        body: {
          queue_name: name,
          ...(this.jurisdiction ? { jurisdiction: this.jurisdiction } : {}),
        },
      },
    );
  }

  /**
   * Remove this Worker's consumer from a queue, if it holds one.
   *
   * Cloudflare deletes neither a queue a Worker consumes nor that Worker, so
   * every teardown unbinds first. Matched by script, never "the queue's
   * consumer": another Worker's consumer is not this teardown's to remove. The
   * field is spelled three ways across the API, the SDK and wrangler; all are
   * read.
   *
   * `listed` is the queue as {@link listQueues} answered it. Its consumers are
   * read there when it carries as many as it counts, each with its id and its
   * script, which spares a teardown one request per queue of the account;
   * otherwise the queue is asked.
   *
   * Quiet when the queue or the consumer went meanwhile.
   */
  public async deleteQueueConsumer(
    queueId: string,
    scriptName: string,
    listed?: CloudflareQueue,
  ): Promise<void> {
    const path = `/accounts/${this.accountId}/queues/${queueId}/consumers`;
    const scriptOf = (it: CloudflareQueueConsumer) =>
      it.script_name ?? it.script ?? it.service;
    const consumers =
      listed?.consumers &&
      listed.consumers.length === listed.consumers_total_count &&
      listed.consumers.every((it) => it.consumer_id && scriptOf(it))
        ? listed.consumers
        : await this.paginate<CloudflareQueueConsumer>(path, "gone");
    for (const consumer of consumers) {
      if (
        ![consumer.script_name, consumer.script, consumer.service].includes(
          scriptName,
        )
      ) {
        continue;
      }
      await this.fetch(`${path}/${consumer.consumer_id}`, {
        method: "DELETE",
        missing: "gone",
      });
    }
  }

  // -------------------------------------------------------------------------
  // Hyperdrive (the CLI's Postgres path)
  // -------------------------------------------------------------------------

  public async listHyperdrive(): Promise<CloudflareHyperdrive[]> {
    return await this.paginate<CloudflareHyperdrive>(
      `/accounts/${this.accountId}/hyperdrive/configs`,
    );
  }

  /**
   * The Hyperdrive config of that name, creating it from a `postgres://` URL
   * if the account has none.
   */
  public async ensureHyperdrive(
    name: string,
    connectionString: string,
    options: {
      /**
       * The id a previous deploy recorded: checked first, by id.
       */
      knownId?: string;
      /**
       * Whether a config of that name this deploy did not record may be
       * taken over. True on the CLI, which deploys to the operator's own
       * account; false for Lore, whose credential is lent and whose account
       * may hold a stranger's config of the same name (#Q3510).
       */
      adoptByName?: boolean;
    } = {},
  ): Promise<CloudflareHyperdrive> {
    // ⚠️ Updated, always, never compared (#Q3510): Cloudflare never returns
    // the password, so a rotation cannot be detected, and the origin is
    // PATCHed on every deploy instead. The same body sets caching off.
    if (options.knownId) {
      const known = await this.getHyperdrive(options.knownId);
      if (known?.name === name) {
        return await this.updateHyperdrive(known.id, connectionString);
      }
    }
    const existing = (await this.listHyperdrive()).find(
      (it) => it.name === name,
    );
    if (existing) {
      if (options.adoptByName === false) {
        throw new AlephaError(
          `A Hyperdrive config named '${name}' already exists in this account, and this copy never recorded it: refusing to take it over or overwrite its origin. Remove or rename it, or deploy under another name.`,
        );
      }
      return await this.updateHyperdrive(existing.id, connectionString);
    }
    return await this.fetch<CloudflareHyperdrive>(
      `/accounts/${this.accountId}/hyperdrive/configs`,
      {
        method: "POST",
        body: { name, ...this.hyperdriveSettings(connectionString) },
      },
    );
  }

  /**
   * One config by id, or `undefined` when the account has none by that id.
   */
  public async getHyperdrive(
    configId: string,
  ): Promise<CloudflareHyperdrive | undefined> {
    return await this.fetch<CloudflareHyperdrive | undefined>(
      `/accounts/${this.accountId}/hyperdrive/configs/${encodeURIComponent(configId)}`,
      { missing: "undefined" },
    );
  }

  /**
   * Point a config at `connectionString` again, with caching off: what
   * makes a rotated password reach Cloudflare on the next deploy.
   */
  public async updateHyperdrive(
    configId: string,
    connectionString: string,
  ): Promise<CloudflareHyperdrive> {
    return await this.fetch<CloudflareHyperdrive>(
      `/accounts/${this.accountId}/hyperdrive/configs/${encodeURIComponent(configId)}`,
      { method: "PATCH", body: this.hyperdriveSettings(connectionString) },
    );
  }

  /**
   * What a create and an update both send: the origin, caching off, and the
   * URL's `sslmode` when it names one Hyperdrive takes.
   *
   * Caching is off because an ORM must not serve a stale read right after a
   * write: Hyperdrive does not invalidate its cache on a write (#F1488).
   */
  protected hyperdriveSettings(connectionString: string): {
    origin: ReturnType<CloudflareProvisionClient["hyperdriveOrigin"]>;
    caching: { disabled: true };
    mtls?: { sslmode: "require" | "verify-ca" | "verify-full" };
  } {
    const sslmode = new PostgresUrlReader()
      .read(connectionString)
      .searchParams.get("sslmode");
    return {
      origin: this.hyperdriveOrigin(connectionString),
      caching: { disabled: true },
      ...(sslmode === "require" ||
      sslmode === "verify-ca" ||
      sslmode === "verify-full"
        ? { mtls: { sslmode } }
        : {}),
    };
  }

  public async deleteHyperdrive(configId: string): Promise<void> {
    await this.fetch(
      `/accounts/${this.accountId}/hyperdrive/configs/${configId}`,
      { method: "DELETE", missing: "gone" },
    );
  }

  /**
   * A `postgres://` URL as Hyperdrive's origin fields.
   */
  protected hyperdriveOrigin(connectionString: string): {
    scheme: string;
    host: string;
    port: number;
    database: string;
    user: string;
    password: string;
  } {
    const url = new PostgresUrlReader().read(connectionString);
    return {
      scheme: "postgres",
      host: url.hostname,
      port: Number(url.port) || 5432,
      database: url.pathname.slice(1),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
    };
  }

  // -------------------------------------------------------------------------
  // R2 tokens and the plain bucket delete (the CLI's teardown)
  // -------------------------------------------------------------------------

  /**
   * Delete a bucket as it is, with no wipe: Cloudflare refuses a non-empty
   * one. `alepha infra down` tries this first and empties the bucket over S3
   * only when it fails; {@link deleteR2} is the wipe-then-delete Lore uses
   * for an ephemeral copy.
   */
  public async deleteR2Bucket(name: string): Promise<void> {
    await this.fetch(`/accounts/${this.accountId}/r2/buckets/${name}`, {
      method: "DELETE",
    });
  }

  /**
   * Mint a bucket-scoped R2 API token (an S3 access key and secret), for a
   * teardown to empty a bucket over the S3 protocol. Revoke it with
   * {@link deleteR2Token} as soon as the wipe is done.
   */
  public async createR2Token(
    name: string,
    bucket: string,
  ): Promise<CloudflareR2Token> {
    return await this.fetch<CloudflareR2Token>(
      `/accounts/${this.accountId}/r2/api-tokens`,
      {
        method: "POST",
        body: {
          name,
          policies: [
            {
              effect: "allow",
              permissions: ["admin-read-write"],
              buckets: [bucket],
            },
          ],
        },
      },
    );
  }

  public async deleteR2Token(tokenId: string): Promise<void> {
    await this.fetch(`/accounts/${this.accountId}/r2/api-tokens/${tokenId}`, {
      method: "DELETE",
    });
  }

  /**
   * The account this client acts on.
   */
  public get account(): string {
    return this.accountId;
  }

  // -------------------------------------------------------------------------
  // transport
  // -------------------------------------------------------------------------

  // -------------------------------------------------------------------------
  // Teardown
  //
  // Every delete a recorded teardown calls answers quietly on a 404 (#Q6484):
  // a resource somebody removed by hand, or whose delete went through with
  // its answer lost, is in the state the teardown is trying to reach. Thrown,
  // it stayed in the copy's record and no retry could ever empty it. A 404
  // for a path Cloudflare cannot route says nothing of the resource, and is
  // still thrown: see {@link isUnroutable}.
  // -------------------------------------------------------------------------

  /**
   * ⚠️ **The two stateful deletes below are reachable only for an EPHEMERAL
   * copy**, and this client cannot tell which is which - the caller decides.
   *
   * The line is what a redeploy can put back. A Worker is a build; a KV
   * namespace backs the cache and a queue holds messages in flight, and both
   * come back empty. A database and a bucket are what the build was SERVING,
   * and Cloudflare offers no rename and no archive to soften removing one
   * (`d1.update` takes only `read_replication`, `r2.edit` only a storage
   * class) - so there is no careful version, it is gone.
   *
   * For an ordinary copy, keeping them is also what makes destroy-then-recreate
   * work: `ensureD1` and `ensureR2` resolve by NAME, so a copy rebuilt under
   * the same name finds its database again with its rows intact.
   */

  /**
   * Delete a D1 database, by the id recorded when it was created.
   *
   * ⚠️ **Only ever for an EPHEMERAL copy**, and the caller is what enforces
   * that - a copy that declared at creation, before it held anything, that its
   * data goes when it does. Nothing here can tell one copy from another, which
   * is why the flag lives on the instance and not in this file.
   *
   * By id and never by name: a name is derived from `(project, app, env)` and
   * so is reproducible by anything, while the uuid is what proves this is the
   * database that deploy made. It also survives a rename that a name-based
   * delete would follow into somebody else's database.
   *
   * There is no undo. Cloudflare's own time travel is scoped to a database
   * that still exists.
   */
  public async deleteD1(databaseId: string): Promise<void> {
    await this.fetch(`/accounts/${this.accountId}/d1/database/${databaseId}`, {
      method: "DELETE",
      missing: "gone",
    });
  }

  /**
   * Empty a bucket and then delete it. ⚠️ Ephemeral copies only, as above.
   *
   * Cloudflare refuses to delete a bucket that still holds objects, so the wipe
   * is the precondition rather than a courtesy. It pages because a list answers
   * at most 1000 keys, and stops on a page that returns nothing rather than
   * looping on a bucket that keeps answering.
   *
   * ⚠️ A wipe that fails leaves the bucket ALONE - deleting data this could not
   * confirm it removed is the one thing a teardown must not do quietly.
   */
  public async deleteR2(name: string): Promise<void> {
    for (let page = 0; page < 1_000; page++) {
      const listed = await this.fetch<
        { objects?: Array<{ key: string }> } | undefined
      >(`/accounts/${this.accountId}/r2/buckets/${name}/objects`, {
        query: { per_page: "1000" },
        missing: "gone",
      });
      // `undefined` when the bucket is gone: the delete below settles it.
      const keys = (listed?.objects ?? []).map((it) => it.key);
      if (keys.length === 0) {
        break;
      }
      await this.fetch(
        `/accounts/${this.accountId}/r2/buckets/${name}/objects/delete`,
        { method: "POST", body: { objects: keys.map((key) => ({ key })) } },
      );
    }

    await this.fetch(`/accounts/${this.accountId}/r2/buckets/${name}`, {
      method: "DELETE",
      missing: "gone",
    });
  }

  public async deleteKV(namespaceId: string): Promise<void> {
    await this.fetch(
      `/accounts/${this.accountId}/storage/kv/namespaces/${namespaceId}`,
      { method: "DELETE", missing: "gone" },
    );
  }

  /**
   * Delete a queue, by the id its name resolves to.
   *
   * Answers quietly when no queue of that name is left: a teardown that
   * already removed it, or a queue somebody deleted by hand, is the state this
   * is trying to reach. So is one that went after the list was read.
   *
   * @param listed the account's queues, for a caller that already read them.
   */
  public async deleteQueue(
    name: string,
    listed?: CloudflareQueue[],
  ): Promise<void> {
    const found = (listed ?? (await this.listQueues())).find(
      (it) => it.queue_name === name,
    );
    if (!found) {
      return;
    }
    await this.fetch(`/accounts/${this.accountId}/queues/${found.queue_id}`, {
      method: "DELETE",
      missing: "gone",
    });
  }

  /**
   * The names and types of the secrets a Worker holds, never their values
   * (Cloudflare does not answer those).
   *
   * Read before a deploy so the CLI can name every secret the Worker keeps
   * though the environment no longer declares it: an upload never removes a
   * secret, Cloudflare carries it over to the new version.
   */
  public async listSecrets(
    scriptName: string,
  ): Promise<Array<{ name: string; type: string }>> {
    return await this.fetch<Array<{ name: string; type: string }>>(
      `/accounts/${this.accountId}/workers/scripts/${scriptName}/secrets`,
    );
  }

  /**
   * Read the applied migration tag from a successful Worker metadata list.
   * Lookup failures propagate rather than masquerading as a first deployment.
   */
  public async getWorkerMigrationTag(
    name: string,
  ): Promise<string | undefined> {
    const workers = await this.paginate<CloudflareWorker>(
      `/accounts/${this.accountId}/workers/scripts`,
    );
    const tag = workers.find((worker) => worker.id === name)?.migration_tag;
    if (tag !== undefined && (typeof tag !== "string" || !tag))
      throw new AlephaError("Invalid deployed Durable Object migration tag");
    return tag;
  }

  /**
   * Delete a Worker script.
   *
   * ## ⚠️ `force`, always - and the reason is what a websocket DO actually holds
   *
   * Cloudflare refuses to delete a script something still references: a service
   * binding from another Worker, or a Durable Object namespace. An app using
   * `$websocket` or `$room` always has one, so an unforced delete would leave
   * every realtime app permanently undestroyable.
   *
   * An explicit forced Worker deletion also deletes its actor snapshots.
   * WebSocket room state is volatile, but generic actor state is persistent.
   * Callers must authorize destroying the recorded Worker and its state;
   * there is no separate namespace deletion operation in this client.
   *
   * ⚠️ It also detaches service bindings other Workers hold, which is the real
   * cost of forcing and is why it is stated here rather than assumed.
   * The CLI's `alepha infra down` forces through this same method.
   */
  public async deleteWorker(name: string): Promise<void> {
    await this.fetch(`/accounts/${this.accountId}/workers/scripts/${name}`, {
      method: "DELETE",
      query: { force: "true" },
      missing: "gone",
    });
  }

  /**
   * Every page of a list endpoint.
   *
   * Bounded: a list that never stops growing is a Worker burning its CPU
   * budget on a page cursor that does not advance.
   */
  protected async paginate<T>(path: string, missing?: "gone"): Promise<T[]> {
    const all: T[] = [];
    for (let page = 1; page <= 50; page++) {
      const batch =
        (await this.fetch<T[] | undefined>(path, {
          query: { page: String(page), per_page: "100" },
          missing,
        })) ?? [];
      all.push(...batch);
      if (batch.length < 100) {
        return all;
      }
    }
    return all;
  }

  protected async fetch<T>(
    path: string,
    options: {
      method?: string;
      body?: unknown;
      query?: Record<string, string>;
      /**
       * `"undefined"` answers `undefined` for a 404 instead of throwing: a
       * lookup by id or name, where absence is an answer. `"gone"` is the
       * same for a delete, except that {@link isUnroutable} still throws.
       */
      missing?: "undefined" | "gone";
    } = {},
  ): Promise<T> {
    return (await this.fetchEnvelope<T>(path, options)).result;
  }

  /**
   * {@link fetch}, with the envelope's `messages` beside the result.
   */
  protected async fetchEnvelope<T>(
    path: string,
    options: {
      method?: string;
      body?: unknown;
      query?: Record<string, string>;
      missing?: "undefined" | "gone";
    } = {},
  ): Promise<{ result: T; messages: CloudflareD1ImportNote[] }> {
    const { method = "GET", body, query } = options;
    const url = query
      ? `${this.baseURL}${path}?${new URLSearchParams(query).toString()}`
      : `${this.baseURL}${path}`;

    const extraHeaders: Record<string, string> = {};
    // R2 under a jurisdiction lives in a separate namespace, and every R2 call
    // has to say so or it addresses the global one.
    if (this.jurisdiction && path.includes("/r2/")) {
      extraHeaders["cf-r2-jurisdiction"] = this.jurisdiction;
    }
    if (body !== undefined) {
      extraHeaders["content-type"] = "application/json";
    }
    const headers = CloudflareApiClient.authHeaders(
      this.apiToken,
      extraHeaders,
    );

    return await this.withRetry(method, path, async () => {
      const response = await globalThis.fetch(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });

      if (
        options.missing &&
        response.status === 404 &&
        !(
          options.missing === "gone" &&
          (await this.isUnroutable(response.clone()))
        )
      ) {
        await response.body?.cancel();
        return { result: undefined as T, messages: [] };
      }

      return await CloudflareApiClient.parseEnvelope<T, CloudflareD1ImportNote>(
        response,
        method,
        path,
      );
    });
  }

  /**
   * Whether a 404 is Cloudflare failing to route the path (code 7003, "perhaps
   * your object identifier is invalid?"), which a wrong account id answers too.
   * The resource may be standing in the right one, so a delete that took this
   * for "already gone" would strike a live Worker from its record.
   */
  protected async isUnroutable(response: Response): Promise<boolean> {
    try {
      const body = (await response.json()) as {
        errors?: Array<{ code?: number }>;
      };
      return !!body.errors?.some((it) => it.code === 7003);
    } catch {
      return false;
    }
  }

  /**
   * Run a request, trying it again when the network failed it (#Q6217): one
   * DNS miss must not fail a deploy.
   *
   * ⚠️ **A write is tried again only when nothing was sent.** After a reset
   * or a timeout Cloudflare may have created the database already, and a
   * second `POST` would make another, so that error is thrown as it came. An
   * HTTP answer is an answer, whatever its status, and is never tried again.
   *
   * @param target what the error names: the API path, never a signed URL.
   */
  protected async withRetry<T>(
    method: string,
    target: string,
    request: () => Promise<T>,
  ): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await request();
      } catch (error) {
        if (!this.isRetryable(method, error)) {
          throw error;
        }
        if (attempt >= CloudflareProvisionClient.MAX_ATTEMPTS) {
          throw new AlephaError(
            `Cloudflare could not be reached after ${attempt} attempts (${method} ${target}): ${this.networkReason(error)}`,
            { cause: error },
          );
        }
        await this.backoff(attempt);
      }
    }
  }

  protected isRetryable(method: string, error: unknown): boolean {
    const code = this.networkFailure(error)?.code;
    if (code === undefined) {
      return false;
    }
    return (
      CloudflareProvisionClient.UNSENT_CODES.has(code) ||
      (method === "GET" && CloudflareProvisionClient.LOST_CODES.has(code))
    );
  }

  /**
   * The error of the cause chain that carries a code: Bun puts it on the
   * error `fetch` throws, Node on its `cause`, under a bare "fetch failed".
   */
  protected networkFailure(
    error: unknown,
  ): { code: string; message: string } | undefined {
    let current = error;
    for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
      const { code } = current as { code?: unknown };
      if (typeof code === "string") {
        return { code, message: current.message };
      }
      current = current.cause;
    }
    return undefined;
  }

  /**
   * What the network said, with its code: Node's error for a host with
   * several addresses has a code and no message.
   */
  protected networkReason(error: unknown): string {
    const failure = this.networkFailure(error);
    if (!failure) {
      return String(error);
    }
    return failure.message.includes(failure.code)
      ? failure.message
      : [failure.code, failure.message].filter(Boolean).join(": ");
  }

  /**
   * The wait after try number `attempt`. Its own method so a spec can drive
   * the retries without the wall clock.
   */
  protected async backoff(attempt: number): Promise<void> {
    await new Promise((resolve) =>
      setTimeout(resolve, 2 ** (attempt - 1) * 1000),
    );
  }

  protected hex(bytes: Uint8Array): string {
    let out = "";
    for (const byte of bytes) {
      out += byte.toString(16).padStart(2, "0");
    }
    return out;
  }
}
