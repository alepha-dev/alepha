import { createHmac, timingSafeEqual } from "node:crypto";

import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { SecretProvider } from "alepha/security";

/**
 * Short-lived HMAC-SHA256 git-only job tokens (`lgt_<payload>.<sig>`)
 * accepted exclusively by {@link GitAccessService} (#Q5378, #E219).
 *
 * Derived from `APP_SECRET` under purpose `lore:git-job-token:v1`, keeping
 * `JobKeyService`'s `ak_lorejob_` MCP-only boundary completely intact.
 */
export class LoreGitTokenService {
  public static readonly PREFIX = "lgt_";
  public static readonly PURPOSE = "lore:git-job-token:v1";
  public static readonly TTL_SECONDS = 3600;

  protected readonly secrets = $inject(SecretProvider);
  protected readonly dt = $inject(DateTimeProvider);

  /**
   * Mint a 1-hour HMAC-signed git-only token scoped to one repository and
   * one running host job.
   */
  public mint(input: {
    repoId: number;
    projectId: number;
    write: boolean;
    /**
     * A write that may only create tags (#Q5852): a protected CI run's,
     * which may tag a release and push nothing else.
     */
    tagsOnly?: boolean;
    jobId: string;
    userId?: string;
    ttlSeconds?: number;
  }): { token: string; expiresAt: string } {
    const ttl = input.ttlSeconds ?? LoreGitTokenService.TTL_SECONDS;
    const expMs = this.dt.nowMillis() + ttl * 1000;
    const payload: LoreGitTokenPayload = {
      repoId: input.repoId,
      projectId: input.projectId,
      write: input.write,
      ...(input.tagsOnly ? { tagsOnly: true } : {}),
      jobId: input.jobId,
      ...(input.userId ? { userId: input.userId } : {}),
      exp: Math.floor(expMs / 1000),
    };
    const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
      "base64url",
    );
    const sig = this.sign(encoded);
    return {
      token: `${LoreGitTokenService.PREFIX}${encoded}.${sig}`,
      expiresAt: new Date(expMs).toISOString(),
    };
  }

  /**
   * Verify signature and expiry of an `lgt_` token. Returns undefined if
   * malformed, tampered, or expired.
   */
  public verify(token: string): LoreGitTokenPayload | undefined {
    if (!token.startsWith(LoreGitTokenService.PREFIX)) return undefined;
    const body = token.slice(LoreGitTokenService.PREFIX.length);
    const dot = body.indexOf(".");
    if (dot <= 0 || dot === body.length - 1) return undefined;
    const encoded = body.slice(0, dot);
    const provided = body.slice(dot + 1);
    const expected = this.sign(encoded);
    const a = Buffer.from(provided, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return undefined;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    } catch {
      return undefined;
    }
    if (!this.isValidPayload(parsed)) return undefined;
    if (parsed.exp <= Math.floor(this.dt.nowMillis() / 1000)) {
      return undefined;
    }
    return parsed;
  }

  protected sign(encoded: string): string {
    const key = createHmac("sha256", this.secrets.secretKey)
      .update(LoreGitTokenService.PURPOSE)
      .digest();
    return createHmac("sha256", key).update(encoded).digest("base64url");
  }

  protected isValidPayload(value: unknown): value is LoreGitTokenPayload {
    if (typeof value !== "object" || value === null) return false;
    const p = value as Record<string, unknown>;
    return (
      typeof p.repoId === "number" &&
      Number.isInteger(p.repoId) &&
      typeof p.projectId === "number" &&
      Number.isInteger(p.projectId) &&
      typeof p.write === "boolean" &&
      (p.tagsOnly === undefined || typeof p.tagsOnly === "boolean") &&
      typeof p.jobId === "string" &&
      p.jobId.length > 0 &&
      (p.userId === undefined || typeof p.userId === "string") &&
      typeof p.exp === "number" &&
      Number.isInteger(p.exp)
    );
  }
}

export interface LoreGitTokenPayload {
  repoId: number;
  projectId: number;
  write: boolean;
  /**
   * Every ref a push names must be a new tag (#Q5852): enforced at
   * `git-receive-pack` by `GitHttpController`.
   */
  tagsOnly?: boolean;
  jobId: string;
  userId?: string;
  exp: number;
}
