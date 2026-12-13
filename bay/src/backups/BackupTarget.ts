import { createHash } from "node:crypto";

/** One object a target holds, as a listing reports it. */
export interface TargetObject {
  key: string;
  size: number;
}

/**
 * Where backups go. Keys are `/`-separated and relative to the target's
 * own root; the target adds its prefix. Every write of a file streams it,
 * and every read hands back a stream: a backup is never held in memory.
 */
export interface BackupTarget {
  /** What it is, for logs and `bay apps backup`: `s3://bucket/prefix`. */
  readonly label: string;
  /** Stream a local file to `key`; the bytes stored. */
  putFile(key: string, path: string): Promise<number>;
  put(key: string, body: string | Uint8Array): Promise<void>;
  /** The object's bytes, or undefined when it does not exist. */
  get(key: string): Promise<Uint8Array | undefined>;
  stream(key: string): Promise<ReadableStream<Uint8Array>>;
  /** Every object under a prefix, however many pages that takes. */
  list(prefix: string): Promise<TargetObject[]>;
  delete(key: string): Promise<void>;
  /** Reach it once, cheaply: throws what went wrong. */
  probe(): Promise<void>;
  /**
   * The secret a manifest is signed with: only a holder of the backup
   * credentials can write a manifest a restore accepts.
   */
  readonly signingKey: Buffer;
}

export interface S3TargetOptions {
  endpoint: string;
  bucket: string;
  prefix: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

const PART_SIZE = 8 * 1024 * 1024;

const trimSlashes = (s: string) => s.replace(/^\/+|\/+$/g, "");

/** The S3 target, on Bun's own client: signed, multipart, streaming. */
export class S3Target implements BackupTarget {
  public readonly label: string;
  public readonly signingKey: Buffer;
  protected readonly client: Bun.S3Client;
  protected readonly prefix: string;

  constructor(options: S3TargetOptions) {
    this.prefix = trimSlashes(options.prefix);
    this.label = `s3://${options.bucket}${this.prefix ? `/${this.prefix}` : ""}`;
    this.client = new Bun.S3Client({
      endpoint: options.endpoint,
      bucket: options.bucket,
      region: options.region,
      accessKeyId: options.accessKeyId,
      secretAccessKey: options.secretAccessKey,
    });
    this.signingKey = createHash("sha256")
      .update("bay-backup-manifest:v1\0")
      .update(options.secretAccessKey)
      .digest();
  }

  protected full(key: string): string {
    return this.prefix ? `${this.prefix}/${key}` : key;
  }

  public async putFile(key: string, path: string): Promise<number> {
    // Bun streams the file and switches to a multipart upload past one part.
    const file = Bun.file(path);
    await this.client
      .file(this.full(key), { partSize: PART_SIZE, queueSize: 2, retry: 3 })
      .write(file);
    return file.size;
  }

  public async put(key: string, body: string | Uint8Array): Promise<void> {
    await this.client.write(this.full(key), body);
  }

  public async get(key: string): Promise<Uint8Array | undefined> {
    try {
      return await this.client.file(this.full(key)).bytes();
    } catch (error) {
      if ((error as { code?: string }).code === "NoSuchKey") return undefined;
      throw error;
    }
  }

  public async stream(key: string): Promise<ReadableStream<Uint8Array>> {
    return this.client.file(this.full(key)).stream();
  }

  public async list(prefix: string): Promise<TargetObject[]> {
    const out: TargetObject[] = [];
    const strip = this.prefix ? this.prefix.length + 1 : 0;
    let continuationToken: string | undefined;
    do {
      const page = await this.client.list({
        prefix: this.full(prefix),
        continuationToken,
        maxKeys: 1000,
      });
      for (const o of page.contents ?? [])
        out.push({ key: o.key.slice(strip), size: Number(o.size ?? 0) });
      continuationToken = page.isTruncated
        ? page.nextContinuationToken
        : undefined;
    } while (continuationToken);
    return out;
  }

  public async delete(key: string): Promise<void> {
    await this.client.delete(this.full(key));
  }

  public async probe(): Promise<void> {
    // A prefix nothing lives under: cheap, and it exercises exactly what a
    // backup needs (reach, sign, list).
    await this.client.list({ prefix: this.full("bay-probe/"), maxKeys: 1 });
  }
}
